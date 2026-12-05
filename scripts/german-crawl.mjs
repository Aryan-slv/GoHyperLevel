#!/usr/bin/env node
/**
 * Opens every route, linked page, tab and "New/Add/Edit" dialog of a fresh English instance with a few sample records and
 * lists the German it shows (docs/fix-plan-calls-and-english.md, step B-1). The instance is a throwaway data folder: no
 * keys, no timers, so nothing can be sent or bought.
 *
 *   npx vite build && node scripts/german-crawl.mjs [--out report.json] [--max 400] [--only agency,settings]
 *
 * --only keeps to those pages, with every dialog opener instead of the first six. Server texts are in English as on an
 * English install (PGHL_CONTENT_LANG=en).
 *
 * Playwright as for scripts/screenshots.mjs (project, global npm folder or PLAYWRIGHT_MODULE).
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { looksGerman } from './german-words.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const max = Number(arg('--max', 400));
const only = arg('--only')?.split(',');
const wanted = (path) => !only || only.some((o) => path === `/app/${o}` || path.startsWith(`/app/${o}/`) || path.startsWith(`/app/${o}?`));
const port = 4890 + Math.floor(Math.random() * 100);
const base = `http://localhost:${port}`;

function loadPlaywright() {
  const global = () => join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8', shell: true }).trim(), 'playwright');
  for (const c of [() => process.env.PLAYWRIGHT_MODULE, () => join(root, 'node_modules/playwright'), global]) {
    try {
      return createRequire(import.meta.url)(c());
    } catch {
      /* next */
    }
  }
  throw new Error('Playwright not found – set PLAYWRIGHT_MODULE.');
}

if (!existsSync(join(root, 'dist-web/index.html'))) throw new Error('Run `npx vite build` first.');
const { chromium } = loadPlaywright();
const data = mkdtempSync(join(tmpdir(), 'pghl-german-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PGHL_')));
const server = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', 'server/index.ts'], {
  cwd: root,
  env: { ...env, PGHL_DATA_DIR: data, PORT: String(port), PGHL_BASE_URL: base, PGHL_TICK_MS: '0', PGHL_BACKUPS: '0', PGHL_CONTENT_LANG: 'en', PGHL_WEB_DIR: join(root, 'dist-web') },
  stdio: ['ignore', 'ignore', 'inherit'],
});

const found = new Map(); // text → first place it was seen
const visited = [];
const shown = new Map(); // every visible text → first place
const note = (text, where) => {
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (s && !shown.has(s)) shown.set(s, where);
  if (s && !found.has(s) && looksGerman(s)) found.set(s, where);
};

try {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/healthz`).then((r) => r.ok).catch(() => false)) break;
    if (i > 150) throw new Error('Server did not start');
    await new Promise((r) => setTimeout(r, 200));
  }
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'America/Chicago' });
  const setup = await context.request.post(`${base}/api/auth/setup`, {
    data: { email: 'crawl@example.com', password: randomBytes(12).toString('hex'), name: 'Crawler', locationName: 'Test Land LLC', timezone: 'America/Chicago' },
    headers: { 'x-pghl': '1' },
  });
  if (!setup.ok()) throw new Error(`setup failed: ${setup.status()}`);

  const me = await (await context.request.get(`${base}/api/me`)).json();
  const headers = { 'x-pghl': '1', 'x-location-id': me.locations[0].id };
  // a few records, so that detail pages and filled lists exist
  for (const [path, body] of [
    ['/api/contacts', { first_name: 'Jane', last_name: 'Sample', email: 'jane@example.com', phone: '+12025550123' }],
    ['/api/tasks', { title: 'Sample task' }],
    ['/api/companies', { name: 'Sample Co' }],
  ]) {
    const r = await context.request.post(`${base}${path}`, { data: body, headers });
    if (!r.ok()) console.error(`sample ${path}: ${r.status()}`);
  }

  const page = await context.newPage();
  page.on('dialog', (d) => {
    note(d.message(), page.url().slice(base.length));
    d.dismiss().catch(() => {});
  });
  // error messages the server sends while pages load
  page.on('response', async (r) => {
    if (r.status() < 400 || !r.url().includes('/api/')) return;
    const body = await r.json().catch(() => undefined);
    if (body?.error) note(body.error, `API ${new URL(r.url()).pathname}`);
  });

  const collect = async (where) => {
    await page.evaluate(() => document.querySelectorAll('main details').forEach((d) => (d.open = true)));
    const texts = await page.evaluate(() => {
      const out = document.body.innerText.split('\n');
      for (const el of document.querySelectorAll('[title],[placeholder],[aria-label]')) for (const a of ['title', 'placeholder', 'aria-label']) if (el.getAttribute(a)) out.push(el.getAttribute(a));
      for (const o of document.querySelectorAll('option')) out.push(o.textContent);
      return out;
    });
    for (const t of texts) note(t, where);
  };
  const settle = async () => {
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    await page.waitForTimeout(350);
  };

  // every route the app knows (the page switch in main.tsx), also those no menu links to
  const routes = [...readFileSync(join(root, 'web/src/main.tsx'), 'utf8').matchAll(/^    case '([a-z0-9-]+)':/gm)].map((m) => `/app/${m[1]}`);
  const queue = [...new Set(['/app/dashboard', ...routes, ...(only ?? []).map((o) => `/app/${o}`)])].filter(wanted);
  const seen = new Set(queue);
  while (queue.length && visited.length < max) {
    const path = queue.shift();
    try {
      await page.goto(`${base}${path}`, { waitUntil: 'load', timeout: 20000 });
      await settle();
      await collect(path);
      const tabs = page.locator('main [role="tab"], main .tabs button, main .tabs a, main .seg button');
      const count = Math.min(await tabs.count(), 25);
      for (let i = 0; i < count; i++) {
        if (!(await tabs.nth(i).click({ timeout: 1000 }).then(() => true, () => false))) continue;
        await settle();
        await collect(`${path} → tab ${i + 1}`);
      }
      // dialogs and menus behind "New …", "Add …", "Edit …"
      const openers = () => page.locator('main button:visible').filter({ hasText: /^\s*(\+|New|Add|Create|Import|Edit|Configure|Set up)\b/ });
      const dialogs = path.includes('?') ? 0 : Math.min(await openers().count(), only ? 30 : 6);
      for (let i = 0; i < dialogs; i++) {
        const button = openers().nth(i);
        if (!(await button.click({ timeout: 1000 }).then(() => true, () => false))) continue;
        await settle();
        await collect(`${path} → dialog ${i + 1}`);
        await page.goto(`${base}${path}`, { waitUntil: 'load', timeout: 20000 });
        await settle();
      }
      const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
      for (const href of links) {
        const u = new URL(href, base);
        const next = u.pathname + u.search;
        if (u.origin !== base || !u.pathname.startsWith('/app/') || seen.has(next) || !wanted(next) || /logout|download|export/.test(next)) continue;
        seen.add(next);
        queue.push(next);
      }
      visited.push(path);
    } catch (e) {
      console.error(`${path}: ${e.message.split('\n')[0]}`);
    }
    if (visited.length % 20 === 0) console.error(`… ${visited.length} pages, ${found.size} German texts, ${queue.length} queued`);
  }
  await browser.close();
} finally {
  server.kill();
  await new Promise((r) => server.once('exit', r));
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

const report = [...found].map(([text, where]) => ({ where, text }));
console.log(`${visited.length} pages opened, ${report.length} different German texts shown.`);
const perPage = {};
for (const r of report) perPage[r.where.split(' ')[0].split('?')[0]] = (perPage[r.where.split(' ')[0].split('?')[0]] ?? 0) + 1;
console.log(Object.entries(perPage).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([p, n]) => `${String(n).padStart(5)}  ${p}`).join('\n'));
const out = arg('--out');
if (out) writeFileSync(out, JSON.stringify({ visited, report, texts: [...shown] }, null, 1));
