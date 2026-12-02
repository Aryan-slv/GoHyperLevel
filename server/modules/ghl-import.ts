import type { Module } from '../core/app.js';
import { HttpError, bad, notFound, str } from '../core/http.js';
import { openIfSealed, sealSecret } from '../core/secrets.js';
import { id, now } from '../core/util.js';
import {
  GhlClient,
  DEFAULT_PARTS,
  IMPORT_MODES,
  IMPORT_PARTS,
  importContactNotes,
  importFromGhl,
  locationTokenFromAgency,
  previewGhl,
  probeGhl,
  type ImportCursor,
  type ImportLimits,
  type ImportMode,
  type ImportPart,
  type ImportProgress,
} from '../services/ghl-import.js';

interface Job {
  id: string;
  locationId: string;
  status: 'running' | 'paused' | 'done' | 'failed';
  pauseRequested?: boolean;
  progress: ImportProgress;
  cursor?: ImportCursor;
  error?: string;
  startedAt: string;
  updatedAt?: string;
}

const MAX_LIMIT = 1_000_000;
function parseLimits(raw: unknown): ImportLimits | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: ImportLimits = {};
  for (const key of ['contacts', 'opportunities', 'notes'] as const) {
    const v = (raw as Record<string, unknown>)[key];
    if (v === undefined || v === null || v === '') continue;
    const n = typeof v === 'number' ? v : Number(String(v).trim());
    if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
      throw bad(`Invalid ${key} limit: expected an integer between 1 and ${MAX_LIMIT}`);
    }
    out[key] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

interface StateRow {
  location_id: string;
  token_enc: string;
  token_hint: string;
  ghl_location_id: string;
  company_id: string;
  cursor: string;
  status: string;
  progress: string;
  error: string | null;
  started_at: string | null;
  updated_at: string;
}

const jobs = new Map<string, Job>();
const hintOf = (t: string) => (t.length > 8 ? `${t.slice(0, 4)}…${t.slice(-4)}` : t ? '••••' : '');
const parseJson = <T>(raw: string | null | undefined, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

export const ghlImportModule: Module = {
  name: 'ghl-import',
  migrations: [
    [
      '001-ghl-import-state',
      `
      CREATE TABLE IF NOT EXISTS ghl_import_state (
        location_id TEXT PRIMARY KEY REFERENCES locations(id) ON DELETE CASCADE,
        token_enc TEXT NOT NULL DEFAULT '',
        token_hint TEXT NOT NULL DEFAULT '',
        ghl_location_id TEXT NOT NULL DEFAULT '',
        company_id TEXT NOT NULL DEFAULT '',
        cursor TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'idle',
        progress TEXT NOT NULL DEFAULT '{}',
        error TEXT,
        started_at TEXT,
        updated_at TEXT NOT NULL
      );
      `,
    ],
    [
      '002-ghl-import-seen',
      `
      CREATE TABLE IF NOT EXISTS ghl_import_seen (
        location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        external_id TEXT NOT NULL,
        ghl_updated_at TEXT NOT NULL DEFAULT '',
        notes_fetched_at TEXT,
        PRIMARY KEY (location_id, kind, external_id)
      );
      `,
    ],
  ],
  register(app) {
    const { db, router } = app;

    // Any import that was 'running' when the server/container restarted is marked 'paused' so it can be resumed.
    db.run(`UPDATE ghl_import_state SET status = 'paused', updated_at = ? WHERE status = 'running'`, now());

    const getState = (locationId: string) => db.get<StateRow>('SELECT * FROM ghl_import_state WHERE location_id = ?', locationId);

    const saveConfig = (locationId: string, patch: { token?: string; ghlLocationId?: string; companyId?: string }) => {
      const cur = getState(locationId);
      const tokenEnc = patch.token ? sealSecret(app, patch.token) : (cur?.token_enc ?? '');
      const tokenHint = patch.token ? hintOf(patch.token) : (cur?.token_hint ?? '');
      const ghlLoc = patch.ghlLocationId !== undefined ? patch.ghlLocationId : (cur?.ghl_location_id ?? '');
      const companyId = patch.companyId !== undefined ? patch.companyId : (cur?.company_id ?? '');
      const ts = now();
      if (cur) {
        db.run(
          `UPDATE ghl_import_state SET token_enc = ?, token_hint = ?, ghl_location_id = ?, company_id = ?, updated_at = ? WHERE location_id = ?`,
          tokenEnc,
          tokenHint,
          ghlLoc,
          companyId,
          ts,
          locationId,
        );
      } else {
        db.run(
          `INSERT INTO ghl_import_state (location_id, token_enc, token_hint, ghl_location_id, company_id, cursor, status, progress, updated_at)
           VALUES (?, ?, ?, ?, ?, '{}', 'idle', '{}', ?)`,
          locationId,
          tokenEnc,
          tokenHint,
          ghlLoc,
          companyId,
          ts,
        );
      }
    };

    const saveRunState = (locationId: string, status: Job['status'], progress: ImportProgress, cursor: ImportCursor, error?: string | null, startedAt?: string) => {
      const ts = now();
      db.run(
        `UPDATE ghl_import_state SET status = ?, progress = ?, cursor = ?, error = ?, started_at = COALESCE(?, started_at), updated_at = ? WHERE location_id = ?`,
        status,
        JSON.stringify(progress),
        JSON.stringify(cursor),
        error ?? null,
        startedAt ?? null,
        ts,
        locationId,
      );
    };

    const jobFromRow = (row: StateRow | undefined): Job | null => {
      if (!row || row.status === 'idle') return null;
      const progress = parseJson<ImportProgress>(row.progress, { part: '', done: 0, log: [], counts: {} });
      const cursor = parseJson<ImportCursor>(row.cursor, {});
      return {
        id: `saved-${row.location_id}`,
        locationId: row.location_id,
        status: (['running', 'paused', 'done', 'failed'].includes(row.status) ? row.status : 'paused') as Job['status'],
        progress,
        cursor,
        error: row.error ?? undefined,
        startedAt: row.started_at ?? row.updated_at,
        updatedAt: row.updated_at,
      };
    };

    const activeOrSavedJob = (locationId: string): Job | null => {
      const mem = [...jobs.values()].filter((j) => j.locationId === locationId).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0];
      if (mem) return mem;
      return jobFromRow(getState(locationId));
    };

    const resolveToken = (locationId: string, rawToken?: unknown): string => {
      const passed = typeof rawToken === 'string' ? rawToken.trim() : '';
      if (passed) return passed;
      const saved = getState(locationId)?.token_enc;
      const opened = saved ? openIfSealed(app, saved) : '';
      if (!opened) throw bad('GHL Token is required');
      return opened;
    };

    router.get('/api/import/ghl/config', 'location', (ctx) => {
      const row = getState(ctx.locationId);
      return {
        hasToken: !!row?.token_enc,
        tokenHint: row?.token_hint ?? '',
        ghl_location_id: row?.ghl_location_id ?? '',
        company_id: row?.company_id ?? '',
        job: activeOrSavedJob(ctx.locationId),
      };
    });

    router.put('/api/import/ghl/config', 'location', (ctx) => {
      if (ctx.viaApiKey) throw bad('UI only');
      const token = typeof ctx.body?.token === 'string' ? ctx.body.token.trim() : undefined;
      const ghlLocationId = typeof ctx.body?.ghl_location_id === 'string' ? ctx.body.ghl_location_id.trim() : undefined;
      const companyId = typeof ctx.body?.company_id === 'string' ? ctx.body.company_id.trim() : undefined;
      saveConfig(ctx.locationId, { token: token || undefined, ghlLocationId, companyId });
      const row = getState(ctx.locationId);
      return { hasToken: !!row?.token_enc, tokenHint: row?.token_hint ?? '', ghl_location_id: row?.ghl_location_id ?? '', company_id: row?.company_id ?? '' };
    });

    router.delete('/api/import/ghl/config', 'location', (ctx) => {
      if (ctx.viaApiKey) throw bad('UI only');
      db.run('DELETE FROM ghl_import_state WHERE location_id = ?', ctx.locationId);
      return { ok: true };
    });

    const ghlClient = (tokenStr: string, pauseMs?: number) => {
      const customFetch = (app.services as Record<string, any>).ghlFetch as typeof fetch | undefined;
      return new GhlClient(tokenStr, customFetch ?? fetch, pauseMs ?? (customFetch ? 0 : 120));
    };

    router.post('/api/import/ghl/probe', 'location', async (ctx) => {
      if (ctx.viaApiKey) throw new HttpError(403, 'UI only');
      const tokenStr = resolveToken(ctx.locationId, ctx.body?.token);
      const manualLoc = str(ctx.body?.ghl_location_id, 'GHL-Location') || getState(ctx.locationId)?.ghl_location_id || '';
      saveConfig(ctx.locationId, { token: typeof ctx.body?.token === 'string' && ctx.body.token.trim() ? ctx.body.token.trim() : undefined, ghlLocationId: manualLoc || undefined });
      return probeGhl(ghlClient(tokenStr), manualLoc || undefined);
    });

    router.post('/api/import/ghl/preview', 'location', async (ctx) => {
      if (ctx.viaApiKey) throw new HttpError(403, 'UI only');
      const savedRow = getState(ctx.locationId);
      let tokenStr = resolveToken(ctx.locationId, ctx.body?.token);
      const ghlLoc = str(ctx.body?.ghl_location_id, 'GHL-Location') || savedRow?.ghl_location_id || '';
      if (!ghlLoc) throw bad('GHL Location ID is required');
      const companyId = str(ctx.body?.company_id, 'Company ID') || savedRow?.company_id || '';
      const parts = (Array.isArray(ctx.body?.parts) && ctx.body.parts.length ? ctx.body.parts : DEFAULT_PARTS).filter((p: string) => (IMPORT_PARTS as readonly string[]).includes(p)) as ImportPart[];
      if (companyId) {
        const minted = await locationTokenFromAgency(ghlClient(tokenStr), companyId, ghlLoc);
        if (minted) tokenStr = minted;
      }
      return previewGhl(app, ctx.locationId, ghlClient(tokenStr), ghlLoc, parts);
    });

    router.post('/api/import/ghl', 'location', async (ctx) => {
      if (ctx.viaApiKey) throw new HttpError(403, 'UI only');
      if ([...jobs.values()].some((j) => j.locationId === ctx.locationId && j.status === 'running')) throw bad('An import is already running');
      const savedRow = getState(ctx.locationId);
      let tokenStr = resolveToken(ctx.locationId, ctx.body?.token);
      const ghlLoc = str(ctx.body?.ghl_location_id, 'GHL-Location') || savedRow?.ghl_location_id || '';
      if (!ghlLoc) throw bad('GHL Location ID is required');
      const companyId = str(ctx.body?.company_id, 'Company ID') || savedRow?.company_id || '';
      const limits = parseLimits(ctx.body?.limits);
      const rawMode = ctx.body?.mode;
      const mode: ImportMode = rawMode === undefined || rawMode === '' ? 'new_only' : (rawMode as ImportMode);
      if (!IMPORT_MODES.includes(mode)) throw bad(`Invalid mode: expected one of ${IMPORT_MODES.join(', ')}`);
      saveConfig(ctx.locationId, { token: typeof ctx.body?.token === 'string' && ctx.body.token.trim() ? ctx.body.token.trim() : undefined, ghlLocationId: ghlLoc, companyId });

      const parts = (Array.isArray(ctx.body?.parts) && ctx.body.parts.length ? ctx.body.parts : DEFAULT_PARTS).filter((p: string) => (IMPORT_PARTS as readonly string[]).includes(p)) as ImportPart[];
      const resume = ctx.body?.resume !== false;
      const savedCursor = resume ? parseJson<ImportCursor>(savedRow?.cursor, {}) : {};
      const savedProgress = resume ? parseJson<ImportProgress>(savedRow?.progress, { part: 'start', done: 0, log: [], counts: {} }) : { part: 'start', done: 0, log: [], counts: {} };

      if (companyId) {
        const minted = await locationTokenFromAgency(ghlClient(tokenStr), companyId, ghlLoc);
        if (minted) tokenStr = minted;
      }
      const startedAt = new Date().toISOString();
      const job: Job = {
        id: id(),
        locationId: ctx.locationId,
        status: 'running',
        progress: { part: savedProgress.part || 'start', done: savedProgress.done || 0, total: savedProgress.total, log: [...(savedProgress.log ?? [])], counts: { ...(savedProgress.counts ?? {}) } },
        cursor: savedCursor,
        startedAt,
      };
      jobs.set(job.id, job);
      saveRunState(ctx.locationId, 'running', job.progress, savedCursor, null, startedAt);

      importFromGhl(app, ctx.locationId, ghlClient(tokenStr), ghlLoc, parts, job.progress, {
        cursor: savedCursor,
        limits,
        mode,
        shouldPause: () => !!job.pauseRequested,
        onSave: (cursor, progress) => {
          job.cursor = cursor;
          job.updatedAt = now();
          saveRunState(ctx.locationId, 'running', progress, cursor);
        },
      })
        .then((result) => {
          const paused = result.stopped === 'paused' || result.stopped === 'limit' || !!job.pauseRequested;
          job.pauseRequested = false;
          job.status = paused ? 'paused' : 'done';
          job.updatedAt = now();
          saveRunState(ctx.locationId, job.status, job.progress, job.cursor ?? {}, null);
        })
        .catch((e) => {
          job.pauseRequested = false;
          job.status = 'failed';
          job.error = (e as Error).message;
          job.updatedAt = now();
          saveRunState(ctx.locationId, 'failed', job.progress, job.cursor ?? {}, job.error);
        });
      return { id: job.id };
    });

    router.post('/api/import/ghl/pause', 'location', (ctx) => {
      if (ctx.viaApiKey) throw new HttpError(403, 'UI only');
      const job = [...jobs.values()].find((j) => j.locationId === ctx.locationId && j.status === 'running');
      if (!job) throw new HttpError(409, 'No import is currently running');
      job.pauseRequested = true;
      job.updatedAt = now();
      return { ok: true, id: job.id, status: job.status, pauseRequested: true };
    });

    // Notes of one contact, fetched when it is opened (at most every 10 minutes per contact).
    const fetched = new Map<string, number>();
    router.post('/api/contacts/:id/ghl-notes', 'location', async (ctx) => {
      const c = db.get<{ id: string; external_id: string | null }>('SELECT id, external_id FROM contacts WHERE id = ? AND location_id = ?', ctx.params.id, ctx.locationId);
      if (!c) throw notFound();
      const row = getState(ctx.locationId);
      const token = row?.token_enc ? openIfSealed(app, row.token_enc) : '';
      if (!c.external_id || !token || Date.now() - (fetched.get(c.id) ?? 0) < 600_000) return { added: 0 };
      fetched.set(c.id, Date.now());
      if (fetched.size > 5000) fetched.delete(fetched.keys().next().value!);
      try {
        return { added: await importContactNotes(app, ctx.locationId, ghlClient(token, 0), c.id, c.external_id) };
      } catch (e) {
        return { added: 0, error: (e as Error).message };
      }
    });

    router.get('/api/import/jobs', 'location', (ctx) => {
      const mem = [...jobs.values()].filter((j) => j.locationId === ctx.locationId).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
      if (mem.length) return mem;
      const saved = jobFromRow(getState(ctx.locationId));
      return saved ? [saved] : [];
    });

    router.get('/api/import/jobs/:id', 'location', (ctx) => {
      const job = jobs.get(ctx.params.id);
      if (job && job.locationId === ctx.locationId) return job;
      if (ctx.params.id === `saved-${ctx.locationId}`) {
        const saved = jobFromRow(getState(ctx.locationId));
        if (saved) return saved;
      }
      throw notFound();
    });
  },
};
