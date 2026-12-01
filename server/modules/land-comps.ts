import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import type { Module } from '../core/app.js';
import { HttpError, bad, notFound, str, type Ctx, type RawResult } from '../core/http.js';
import { openIfSealed, sealSecret } from '../core/secrets.js';
import { escapeHtml } from '../core/template.js';
import { now } from '../core/util.js';
import { permits, resolve, scopeClause } from '../services/record-access.js';

/**
 * Land Comps: comparable-parcel reports kept in the team's own private repository (docs/land-comps.md).
 *
 * Nothing about the parcels or the report layout lives in this code base: the data (`parcels/<key>/data.json`, `work.json`,
 * `index.json`) is read from one repository and the report template (`lib/report_template.js`) from another, with a token the
 * admin enters per sub-account – so only that sub-account sees the parcels. The report is a page with its own scripts; it is
 * shown in a sandboxed frame without access to this app, and saves go through the page around it.
 */

const KEY_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const BRANCH_RE = /^[\w./-]{1,100}$/;
const TEMPLATE_PATH = 'lib/report_template.js';

export interface Store {
  getFile(path: string): Promise<{ sha: string; text: string } | null>;
  /** One commit of all files; refused as a conflict when `guard.path` is no longer at `guard.sha`. */
  commit(files: { path: string; text: string }[], message: string, guard: { path: string; sha: string | null; author: string }): Promise<'ok' | 'conflict' | 'busy'>;
}

/** The repository over GitHub's API. An empty branch reads the repository's default branch. */
export function githubStore(token: string, repo: string, branch: string, fetchImpl: typeof fetch = fetch): Store {
  const api = async (path: string, init: { method?: string; body?: unknown } = {}): Promise<any> => {
    let res: Response;
    try {
      res = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
        method: init.method ?? 'GET',
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json', 'user-agent': 'HyperLevel-LandComps' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new HttpError(502, 'GitHub ist nicht erreichbar');
    }
    const body = await res.json().catch(() => null);
    if (res.ok) return body;
    const message =
      res.status === 401 ? 'GitHub hat den Token abgelehnt (abgelaufen oder widerrufen?)' : res.status === 403 ? 'Der Token darf auf dieses Repository nicht zugreifen (oder GitHub-Limit erreicht)' : res.status === 404 ? 'Repository oder Datei nicht gefunden – darf der Token es sehen?' : `GitHub meldet ${res.status}`;
    throw Object.assign(new HttpError(502, message), { github: res.status });
  };
  const encode = (p: string) => p.split('/').map(encodeURIComponent).join('/');
  const getFile: Store['getFile'] = async (path) => {
    try {
      const file = await api(`/contents/${encode(path)}${branch ? `?ref=${encodeURIComponent(branch)}` : ''}`);
      let content = String(file.content ?? '');
      // Above 1 MB the contents API answers with an empty content: the blob API has it.
      if (!content && file.sha) content = String((await api(`/git/blobs/${file.sha}`)).content ?? '');
      return { sha: String(file.sha), text: Buffer.from(content, 'base64').toString('utf8') };
    } catch (e) {
      if ((e as { github?: number }).github === 404) return null;
      throw e;
    }
  };
  return {
    getFile,
    async commit(files, message, guard) {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (((await getFile(guard.path))?.sha ?? null) !== guard.sha) return 'conflict';
        const head = (await api(`/git/ref/heads/${encode(branch)}`)).object.sha;
        const base = (await api(`/git/commits/${head}`)).tree.sha;
        const tree = [];
        for (const f of files) tree.push({ path: f.path, mode: '100644', type: 'blob', sha: (await api('/git/blobs', { method: 'POST', body: { content: Buffer.from(f.text).toString('base64'), encoding: 'base64' } })).sha });
        const treeSha = (await api('/git/trees', { method: 'POST', body: { base_tree: base, tree } })).sha;
        const who = { name: guard.author, email: 'landcomps@users.noreply.github.com', date: new Date().toISOString() };
        const commit = (await api('/git/commits', { method: 'POST', body: { message, tree: treeSha, parents: [head], author: who, committer: who } })).sha;
        try {
          await api(`/git/refs/heads/${encode(branch)}`, { method: 'PATCH', body: { sha: commit, force: false } });
          return 'ok';
        } catch (e) {
          // Somebody else pushed meanwhile (not a fast forward): rebuild on the new head.
          if ((e as { github?: number }).github !== 422) throw e;
        }
      }
      return 'busy';
    },
  };
}

/** A local folder instead of GitHub – for trying the area on this machine (PGHL_LANDCOMPS_DIR). */
export function folderStore(root: string): Store {
  const file = (path: string) => {
    const full = resolvePath(root, path);
    if (!full.startsWith(resolvePath(root))) throw bad('Ungültiger Pfad');
    return full;
  };
  const getFile: Store['getFile'] = async (path) => {
    const f = file(path);
    return existsSync(f) ? { sha: String(statSync(f).mtimeMs), text: readFileSync(f, 'utf8') } : null;
  };
  return {
    getFile,
    async commit(files, _message, guard) {
      if (((await getFile(guard.path))?.sha ?? null) !== guard.sha) return 'conflict';
      for (const f of files) {
        mkdirSync(dirname(file(f.path)), { recursive: true });
        writeFileSync(file(f.path), f.text);
      }
      return 'ok';
    },
  };
}

const parseJson = <T>(text: string | undefined, fallback: T): T => {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** The HTML inside the template file (`window.__LI_TPL = "…"`) – read as data, never run on the server. */
export function templateHtml(source: string): string {
  const at = source.indexOf('window.__LI_TPL');
  const from = at < 0 ? -1 : source.indexOf('"', at);
  const to = source.lastIndexOf('"');
  const html = from >= 0 && to > from ? parseJson<string>(source.slice(from, to + 1), '') : '';
  if (!html.includes('__DATA__')) throw new HttpError(502, 'Die Berichtsvorlage konnte nicht gelesen werden');
  return html;
}

/**
 * The report saves by calling /api/save and /api/pull on its own server. In the sandboxed frame it has none: those two calls
 * are handed to the page around the frame (web/src/pages/LandComps.tsx), which does them with the person's session.
 */
const BRIDGE = `<script>(function(){var seq=0,waiting={},real=window.fetch.bind(window);
window.addEventListener('message',function(e){if(e.source!==window.parent)return;var m=e.data;if(!m||m.type!=='landcomps:reply')return;var done=waiting[m.id];if(done){delete waiting[m.id];done(m)}});
window.fetch=function(url,init){var path=String(url);if(path!=='/api/save'&&path.indexOf('/api/pull?')!==0)return real(url,init);
return new Promise(function(resolve){var id=++seq;waiting[id]=function(m){resolve({status:m.status,ok:m.status<400,json:function(){return Promise.resolve(m.body)}})};
window.parent.postMessage({type:'landcomps:ask',id:id,action:path==='/api/save'?'save':'pull',body:init&&init.body?JSON.parse(init.body):null},'*')})}})();</script>`;

/**
 * The report asks "your name" before saving and keeps it in localStorage, which a sandboxed frame does not have. It is
 * the signed-in person here: the report finds the name stored, and the question answers itself.
 */
const signedIn = (name: string) =>
  `<script>(function(){var who=${JSON.stringify(name).replace(/</g, '\\u003c')},kept={'landcomps:name':who};
try{Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:function(k){return Object.prototype.hasOwnProperty.call(kept,k)?kept[k]:null},setItem:function(k,v){if(k!=='landcomps:name')kept[k]=String(v)},removeItem:function(k){delete kept[k]}}})}catch(e){}
var ask=window.prompt;window.prompt=function(text,value){return /^Your name/.test(String(text))?who:ask.call(window,text,value)}})();</script>`;

/** The report page: the template filled with the parcel's data and the team's work on it. */
export function renderReport(template: string, data: Record<string, any>, work: Record<string, any> | null, userName = ''): string {
  const merged: Record<string, any> = { ...data };
  if (work) {
    for (const k of ['notes', 'uiState', 'version', 'savedAt', 'savedBy', 'author', 'versionHistory', 'driveUrl', 'parcelKey']) if (work[k] !== undefined) merged[k] = work[k];
    merged.baseVersion = work.version;
  }
  merged.appHost = true;
  const subject = merged.subject ?? {};
  const html = template
    .replace('__DATA__', () => JSON.stringify(merged).replace(/</g, '\\u003c'))
    .replace(/__APN__/g, () => escapeHtml(String(subject.apn ?? '')))
    .replace(/__COUNTY__/g, () => escapeHtml(String(subject.county ?? '')));
  const head = html.search(/<head[^>]*>/i);
  const inject = BRIDGE + (userName ? signedIn(userName) : '');
  if (head < 0) return inject + html;
  const end = html.indexOf('>', head) + 1;
  return html.slice(0, end) + inject + html.slice(end);
}

const REPORT_CSP = [
  // No allow-same-origin: the report's scripts cannot read this app's cookies or call its API.
  'sandbox allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline' https:",
  'img-src https: data: blob:',
  'font-src https: data:',
  'connect-src https://server.arcgisonline.com',
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

interface Config {
  repo: string;
  code_repo: string;
  branch: string;
  token_enc: string;
  token_hint: string;
}

/**
 * The report template in its repository: on the connection's branch if it is there, else on that repository's default branch –
 * the data and the template need not use the same branch name.
 */
const templateStore = (token: string, repo: string, branch: string, fetchImpl?: typeof fetch): Store => {
  const chosen = githubStore(token, repo, branch, fetchImpl);
  return { ...chosen, getFile: async (path) => (await chosen.getFile(path)) ?? (await githubStore(token, repo, '', fetchImpl).getFile(path)) };
};

export const landCompsModule: Module = {
  name: 'land-comps',
  migrations: [
    [
      '001-init',
      `CREATE TABLE land_comps_config (
         location_id TEXT PRIMARY KEY REFERENCES locations(id) ON DELETE CASCADE,
         repo TEXT NOT NULL, code_repo TEXT NOT NULL, branch TEXT NOT NULL DEFAULT 'main',
         token_enc TEXT NOT NULL, token_hint TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
       );`,
    ],
  ],
  register(app) {
    const { db, router } = app;
    const localData = process.env.PGHL_LANDCOMPS_DIR ?? '';
    const localCode = process.env.PGHL_LANDCOMPS_CODE_DIR ?? '';
    const config = (loc: string) => db.get<Config>('SELECT repo, code_repo, branch, token_enc, token_hint FROM land_comps_config WHERE location_id = ?', loc);
    const templates = new Map<string, { at: number; html: string }>();

    /** The two repositories of this sub-account (data and report template). */
    const stores = (loc: string): { data: Store; code: Store; key: string } => {
      if (localData && localCode) return { data: folderStore(localData), code: folderStore(localCode), key: 'local' };
      const c = config(loc);
      if (!c) throw new HttpError(409, 'Land Comps ist noch nicht verbunden');
      const token = openIfSealed(app, c.token_enc);
      const fetchImpl = (app.services as Record<string, any>).landCompsFetch as typeof fetch | undefined;
      return { data: githubStore(token, c.repo, c.branch, fetchImpl), code: templateStore(token, c.code_repo, c.branch, fetchImpl), key: `${c.code_repo}@${c.branch}` };
    };
    const template = async (loc: string) => {
      const s = stores(loc);
      const hit = templates.get(s.key);
      if (hit && Date.now() - hit.at < 5 * 60_000) return hit.html;
      const file = await s.code.getFile(TEMPLATE_PATH);
      if (!file) throw new HttpError(502, 'Die Berichtsvorlage konnte nicht gelesen werden');
      const html = templateHtml(file.text);
      templates.set(s.key, { at: Date.now(), html });
      return html;
    };
    const parcelKey = (ctx: Ctx) => {
      const key = ctx.params.key ?? '';
      if (!KEY_RE.test(key) || /^\.+$/.test(key)) throw bad('Unbekanntes Grundstück');
      return key;
    };
    const parcelFiles = (key: string) => ({ data: `parcels/${key}/data.json`, work: `parcels/${key}/work.json` });
    const rows = async (store: Store) => {
      const file = await store.getFile('index.json');
      // A missing list is a connection problem, not "no parcels": GitHub also answers "not found" when the token may not see it.
      if (!file) throw new HttpError(502, 'index.json nicht gefunden – Daten-Repository, Branch und Zugriff des Tokens prüfen');
      const list = parseJson<any[] | null>(file.text, null);
      if (!Array.isArray(list)) throw new HttpError(502, 'index.json konnte nicht gelesen werden');
      return list.filter((r) => r && KEY_RE.test(String(r.parcelKey)));
    };
    /** Asked before a connection is saved: each repository has to hold what the area reads from it. */
    const check = async (token: string, repo: string, codeRepo: string, branch: string) => {
      const fetchImpl = (app.services as Record<string, any>).landCompsFetch as typeof fetch | undefined;
      const list = await githubStore(token, repo, branch, fetchImpl).getFile('index.json');
      if (!list) throw bad(`Daten-Repository ${repo}: index.json nicht gefunden – Name, Branch und Zugriff des Tokens prüfen`);
      const tpl = await templateStore(token, codeRepo, branch, fetchImpl).getFile(TEMPLATE_PATH);
      if (!tpl) throw bad(`Vorlagen-Repository ${codeRepo}: ${TEMPLATE_PATH} nicht gefunden – Name, Branch und Zugriff des Tokens prüfen`);
    };

    // --- connection (admins) ----------------------------------------------------------------------------------------
    const adminOnly = (ctx: Ctx) => {
      if (ctx.viaApiKey || ctx.user?.role !== 'admin') throw new HttpError(403, 'Nur Admins können die Verbindung ändern');
    };
    const status = (loc: string) => {
      const c = config(loc);
      return { configured: !!c || !!(localData && localCode), local: !!(localData && localCode), repo: c?.repo ?? '', code_repo: c?.code_repo ?? '', branch: c?.branch ?? 'main', token_hint: c?.token_hint ?? '' };
    };
    router.get('/api/land-comps/config', 'location', (ctx) => status(ctx.locationId));
    router.put('/api/land-comps/config', 'location', async (ctx) => {
      adminOnly(ctx);
      const cur = config(ctx.locationId);
      const repo = str(ctx.body.repo, 'Daten-Repository', { required: true, max: 140 });
      const codeRepo = str(ctx.body.code_repo, 'Vorlagen-Repository', { required: true, max: 140 });
      const branch = str(ctx.body.branch, 'Branch', { max: 100 }) || 'main';
      if (!REPO_RE.test(repo) || !REPO_RE.test(codeRepo)) throw bad('Repository als Besitzer/Name angeben');
      if (!BRANCH_RE.test(branch)) throw bad('Ungültiger Branch');
      const token = str(ctx.body.token, 'Token', { max: 300 });
      if (!token && !cur) throw bad('GitHub-Token angeben');
      // A stored token is only ever sent to the repositories it was entered for.
      if (!token && cur && (repo !== cur.repo || codeRepo !== cur.code_repo)) throw bad('Bei anderen Repositorys bitte den Token neu eingeben');
      await check(token || openIfSealed(app, cur!.token_enc), repo, codeRepo, branch);
      db.run(
        `INSERT INTO land_comps_config (location_id, repo, code_repo, branch, token_enc, token_hint, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(location_id) DO UPDATE SET repo = excluded.repo, code_repo = excluded.code_repo, branch = excluded.branch, token_enc = excluded.token_enc, token_hint = excluded.token_hint, updated_at = excluded.updated_at`,
        ctx.locationId,
        repo,
        codeRepo,
        branch,
        token ? sealSecret(app, token) : cur!.token_enc,
        token ? `…${token.slice(-4)}` : cur!.token_hint,
        now(),
      );
      templates.clear();
      return status(ctx.locationId);
    });
    router.delete('/api/land-comps/config', 'location', (ctx) => {
      adminOnly(ctx);
      db.run('DELETE FROM land_comps_config WHERE location_id = ?', ctx.locationId);
      return status(ctx.locationId);
    });

    // --- parcels ------------------------------------------------------------------------------------------------------
    router.get('/api/land-comps', 'location', async (ctx) => ({ parcels: await rows(stores(ctx.locationId).data) }));

    /** One parcel's row plus the opportunities that carry its parcel number (APN). */
    router.get('/api/land-comps/:key', 'location', async (ctx) => {
      const key = parcelKey(ctx);
      const parcel = (await rows(stores(ctx.locationId).data)).find((r) => r.parcelKey === key);
      if (!parcel) throw notFound('Unbekanntes Grundstück');
      return { parcel, opportunities: opportunitiesByApn(ctx, String(parcel.apn ?? '')) };
    });

    /** Opportunities whose APN property (any property with "apn" in its name) or title holds this parcel number. */
    const opportunitiesByApn = (ctx: Ctx, apn: string) => {
      const norm = apn.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (norm.length < 5) return [];
      const access = resolve(app, ctx);
      const scope = scopeClause(access, 'deals', 'o');
      const keys = db.all<{ key: string }>(`SELECT key FROM object_properties WHERE location_id = ? AND object_key = 'opportunity' AND (key LIKE '%apn%' OR label LIKE '%apn%')`, ctx.locationId).map((p) => p.key).filter((k) => /^[a-z0-9_]+$/.test(k)).slice(0, 20);
      const plain = (column: string) => `lower(replace(replace(replace(replace(COALESCE(${column}, ''), '-', ''), '.', ''), ' ', ''), '/', ''))`;
      const matches = [`${plain('o.name')} LIKE ?`, ...keys.map((k) => `${plain(`json_extract(rp.props, '$.${k}')`)} = ?`)];
      return db
        .all<{ id: string; name: string; pipeline_id: string; contact_id: string }>(
          `SELECT o.id, o.name, o.pipeline_id, o.contact_id FROM opportunities o LEFT JOIN record_props rp ON rp.object_key = 'opportunity' AND rp.record_id = o.id
           WHERE o.location_id = ?${scope ? ` AND ${scope.sql}` : ''} AND (${matches.join(' OR ')}) ORDER BY o.updated_at DESC LIMIT 10`,
          ctx.locationId,
          ...(scope?.params ?? []),
          `%${norm}%`,
          ...keys.map(() => norm),
        )
        .filter((o) => permits(app, access, 'deals', o.id))
        .map((o) => ({ id: o.id, name: o.name, pipeline_id: o.pipeline_id }));
    };

    router.get('/api/land-comps/:key/report', 'location', async (ctx) => {
      const key = parcelKey(ctx);
      const store = stores(ctx.locationId).data;
      const files = parcelFiles(key);
      const [data, work, tpl] = await Promise.all([store.getFile(files.data), store.getFile(files.work), template(ctx.locationId)]);
      if (!data) throw notFound('Unbekanntes Grundstück');
      const parsed = parseJson<Record<string, any> | null>(data.text, null);
      if (!parsed) throw new HttpError(502, 'Die Daten dieses Grundstücks konnten nicht gelesen werden');
      return {
        __raw: true,
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': REPORT_CSP, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
        body: renderReport(tpl, parsed, parseJson(work?.text, null), (ctx.user?.name || ctx.user?.email || '').slice(0, 60)),
      } satisfies RawResult;
    });

    // The answers below have the shape the report expects ({ ok, … }).
    router.get('/api/land-comps/:key/work', 'location', async (ctx) => {
      const file = await stores(ctx.locationId).data.getFile(parcelFiles(parcelKey(ctx)).work);
      return file ? { ok: true, work: parseJson(file.text, null) } : { ok: false, notFound: true };
    });

    router.post('/api/land-comps/:key/work', 'location', async (ctx) => {
      const key = parcelKey(ctx);
      const store = stores(ctx.locationId).data;
      const path = parcelFiles(key).work;
      const current = await store.getFile(path);
      const server = parseJson<any>(current?.text, null);
      const version = Number(server?.version) || 0;
      const conflict = (theirs: any) => ({ ok: false, conflict: true, serverVersion: theirs?.version ?? version, serverSavedBy: theirs?.savedBy, serverSavedAt: theirs?.savedAt, theirWork: theirs });
      // Someone saved in between: show their work instead of writing over it (unless the person chose to).
      if (current && !ctx.body.force && Number(ctx.body.baseVersion) !== version) return conflict(server);
      const incoming = ctx.body.work;
      if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) throw bad('Nichts zu speichern');
      const by = (ctx.user?.name || ctx.user?.email || 'HyperLevel').slice(0, 60);
      const savedAt = now();
      const next = version + 1;
      const history = Array.isArray(incoming.versionHistory) ? incoming.versionHistory : [];
      const work = { ...incoming, parcelKey: key, version: next, savedAt, savedBy: by, versionHistory: [...history, { v: next, at: savedAt, savedBy: by }].slice(-40) };

      const list = await rows(store);
      const subject = work.subject ?? {};
      const entry = { parcelKey: key, owner: subject.owner || '', apn: subject.apn || '', county: subject.county || '', state: subject.state || '', acres: subject.acres == null ? '' : String(subject.acres), version: next, savedBy: by, savedAt };
      const at = list.findIndex((r) => r.parcelKey === key);
      // Work without a subject (older files) keeps what the list already says about the parcel.
      if (at >= 0) list[at] = { ...list[at], ...(work.subject ? entry : { version: next, savedBy: by, savedAt }), status: list[at].status || 'new' };
      else list.push({ ...entry, status: 'new' });
      list.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));

      const done = await store.commit(
        [
          { path, text: `${JSON.stringify(work, null, 1)}\n` },
          { path: 'index.json', text: `${JSON.stringify(list, null, 1)}\n` },
        ],
        `Update ${subject.owner || key} — v${next}`,
        { path, sha: current?.sha ?? null, author: by },
      );
      if (done === 'conflict') return conflict(parseJson((await store.getFile(path))?.text, null));
      if (done === 'busy') throw new HttpError(503, 'Das Repository ändert sich gerade – bitte noch einmal speichern');
      return { ok: true, version: next, savedAt, savedBy: by };
    });
  },
};
