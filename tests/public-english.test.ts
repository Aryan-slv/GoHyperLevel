import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
// @ts-expect-error – plain .mjs script without type declarations
import { looksGerman } from '../scripts/german-words.mjs';
import { translateText } from '../server/i18n/public-en';
import { unsubscribeToken } from '../server/services/messaging';
import { DEFAULT_FOLLOWUP, DEFAULT_NOSHOW, DEFAULT_SMS_REMINDER } from '../server/services/booking-rules';
import { berlinDay, startTestApp } from './helpers';

/** What a customer sees on an instance with PGHL_CONTENT_LANG=en: public pages, e-mails and SMS without German. */
describe('English for customers', () => {
  let t: Awaited<ReturnType<typeof startTestApp>>;
  const german: string[] = [];
  const all: string[] = [];
  const check = (where: string, text: string) => {
    // what the page's own script writes on screen later: its quoted texts
    for (const [script] of text.matchAll(/<script(?![^>]*src=)[\s\S]*?<\/script>/gi))
      for (const m of script.matchAll(/'([^'\\\n]+)'|"([^"\\\n]+)"|>([^<>'"`{}();=+]+)</g)) {
        const s = (m[1] ?? m[2] ?? m[3]!).trim();
        if (/ |[äöüÄÖÜß]/.test(s) && !/[<>{}=]/.test(s) && looksGerman(s)) german.push(`${where} script | ${s}`);
      }
    const visible = text
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/\b(placeholder|title|aria-label|alt)="([^"]*)"/g, '>$2<')
      .replace(/<[^>]+>/g, '\n');
    for (const line of visible.split('\n').map((l) => l.trim())) {
      if (line) all.push(`${where} | ${line}`);
      if (line && looksGerman(line)) german.push(`${where} | ${line}`);
    }
  };
  const page = async (path: string) => {
    const res = await t.api.raw(path);
    check(path.replace(/[\w-]{16,}/, '…'), await res.text());
  };

  beforeAll(async () => {
    t = await startTestApp({ contentLang: 'en', currency: 'USD' });
    await t.setup();
  });
  afterAll(async () => {
    await t.close();
  });

  it('has no German on public pages, in booking mails or in the default follow-ups', async () => {
    const contact = (await t.api.post('/api/contacts', { first_name: 'Jane', email: 'jane@example.com', phone: '+12025550123' })).data;

    const cal = (await t.api.post('/api/calendars', { name: 'Intro call' })).data;
    await page(`/book/${cal.slug}`);
    let slot: string | undefined;
    for (let day = 1; day < 14 && !slot; day++) {
      const d = berlinDay(day);
      const r = (await t.api.get(`/api/public/calendars/${cal.slug}/slots?from=${d}&to=${d}&date=${d}`)).data;
      slot = JSON.stringify(r).match(/\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})/)?.[0];
    }
    expect(slot).toBeTruthy();
    const booked = await t.api.post(`/api/public/calendars/${cal.slug}/book`, { start: slot, first_name: 'Jane', email: 'jane@example.com' });
    expect(booked.data?.error ?? "").toBe("");
    const token = JSON.stringify(booked.data).match(/book\/manage\/([\w-]+)|"manage_token":"([\w-]+)"/);
    if (token) await page(`/book/manage/${token[1] ?? token[2]}`);

    const form = (await t.api.post('/api/forms', { name: 'Contact us' })).data;
    await page(`/f/${form.id}`);
    const bad = await t.api.post(`/api/public/forms/${form.id}/submit`, {});
    if (bad.data?.error) check('form error', bad.data.error);

    const item = { description: 'Survey', name: 'Survey', qty: 1, price_cents: 25000, tax_rate: 0 };
    const pipeline = (await t.api.get('/api/pipelines')).data[0];
    const deal = (await t.api.post('/api/opportunities', { name: 'Deal', contact_id: contact.id, pipeline_id: pipeline.id, stage_id: pipeline.stages[0].id })).data;
    const quote = (await t.api.post('/api/quotes', { deal_id: deal.id, title: 'Offer', items: [item] })).data;
    expect(quote.error ?? '').toBe('');
    expect(quote.url).toBeTruthy();
    await t.api.post(`/api/quotes/${quote.id}/send`, { channel: 'email' });
    await page(new URL(quote.url).pathname);
    const invoice = (await t.api.post('/api/invoices', { contact_id: contact.id, title: 'Work', items: [item] })).data;
    await t.api.post(`/api/invoices/${invoice.id}/finalise`, {});
    if (invoice.public_token) await page(`/i/${invoice.public_token}`);

    await page('/book/does-not-exist');
    await page('/f/does-not-exist');

    // the PDFs: the invoice, and the quote's estimate once the customer accepted it uses the same layout
    const pdf = async (where: string, path: string) => {
      const res = await t.api.raw(path);
      expect(res.status).toBe(200);
      const raw = Buffer.from(await res.arrayBuffer()).toString('latin1');
      const lines = [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1]!.replace(/\\(.)/g, '$1'));
      expect(lines.length).toBeGreaterThan(10);
      check(where, lines.join('\n'));
      return lines.join('\n');
    };
    const text = await pdf('invoice pdf', `/i/${invoice.public_token}/pdf`);
    expect(text).toContain('$250.00');
    expect((await t.api.get(`/api/opportunities/${deal.id}`)).data.currency ?? deal.currency).toBe('USD');
    expect(quote.currency).toBe('USD');

    // sending the invoice, signing and declining quotes, a contract, preferences and unsubscribing
    const ok = async (where: string, call: Promise<{ data: any }>) => {
      const data = (await call).data;
      if (data?.error) check(`${where} error`, data.error);
      return data;
    };
    await ok('invoice send', t.api.post(`/api/invoices/${invoice.id}/send`, { channel: 'email' }));
    const token2 = (url: string) => new URL(url).pathname.split('/').pop()!;
    await ok('accept', t.api.post(`/api/public/quotes/${token2(quote.url)}/accept`, { name: 'Jane Doe', signature: 'Jane Doe', agree: true }));
    await page(new URL(quote.url).pathname);
    const second = (await t.api.post('/api/quotes', { deal_id: deal.id, title: 'Second offer', items: [item] })).data;
    await ok('quote send', t.api.post(`/api/quotes/${second.id}/send`, { channel: 'email' }));
    await ok('decline', t.api.post(`/api/public/quotes/${token2(second.url)}/decline`, { reason: 'Too late' }));
    await page(new URL(second.url).pathname);
    const contract = (await t.api.post('/api/contracts', { contact_id: contact.id, title: 'Agreement', content: 'Terms' })).data;
    await ok('contract send', t.api.post(`/api/contracts/${contract.id}/send`, { channel: 'email' }));
    await page(`/s/${contract.public_token}`);
    await page(new URL(t.app.services.consent!.prefsUrl!(contact.id)).pathname);
    const unsub = `/u/${contact.id}/${unsubscribeToken(t.app, contact.id)}`;
    await page(unsub);
    check('unsubscribed', await (await t.api.raw(unsub, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=1' })).text());
    await page(unsub);

    // everything the app wrote to this contact so far
    await new Promise((r) => setTimeout(r, 300));
    for (const m of t.app.db.all<{ channel: string; subject: string; body: string }>('SELECT channel, subject, body FROM messages')) check(`message ${m.channel}`, `${m.subject}\n${m.body}`);

    // the default follow-ups with their merge fields filled in
    const fill = (s: string) => s.replace(/\{\{contact[^}]*\}\}/g, 'Jane').replace(/\{\{[^}]*\}\}/g, 'X');
    for (const d of [DEFAULT_FOLLOWUP, DEFAULT_NOSHOW]) for (const s of Object.values(d)) check('follow-up default', translateText(fill(s)));
    check('sms reminder default', translateText(fill(DEFAULT_SMS_REMINDER)));

    if (process.env.GERMAN_OUT) {
      writeFileSync(process.env.GERMAN_OUT, [...new Set(german)].join('\n'));
      writeFileSync(`${process.env.GERMAN_OUT}.all`, [...new Set(all)].join('\n'));
    }
    expect([...new Set(german)]).toEqual([]);
  });

  it('has no German in surveys, review requests and the member portal', async () => {
    german.length = 0;
    all.length = 0;
    const loc = t.api.location;
    const contact = (await t.api.post('/api/contacts', { first_name: 'Sam', email: 'sam@example.com', tags: ['survey'] })).data;
    const sent = () => t.app.db.all<{ subject: string; body: string }>('SELECT subject, body FROM messages WHERE contact_id = ?', contact.id);
    const link = (re: RegExp) => sent().map((m) => m.body.match(re)?.[0]).find(Boolean);
    const form = { 'content-type': 'application/x-www-form-urlencoded' };
    const post = async (where: string, path: string, body: string) => check(where, await (await t.api.raw(path, { method: 'POST', headers: form, body })).text());

    const nps = (await t.api.post('/api/surveys/nps', { name: 'NPS', tags: ['survey'] })).data;
    await t.api.post(`/api/surveys/nps/${nps.id}/send`);
    await t.app.services.npsTick!();
    const npsPath = link(/\/survey\/nps\/[\w.-]+/);
    expect(npsPath).toBeTruthy();
    await page(npsPath!);
    await post('nps thanks', npsPath!, 'score=9&comment=Great');

    const ticket = (await t.api.post('/api/tickets', { subject: 'Help', contact_id: contact.id })).data;
    await t.api.post(`/api/surveys/csat/${ticket.ticket?.id ?? ticket.id}/send`);
    const csatPath = link(/\/survey\/csat\/[\w.-]+/);
    expect(csatPath).toBeTruthy();
    await page(csatPath!);
    await post('csat answer', csatPath!, 'score=2&comment=Slow');
    await page(`${csatPath}/danke`);

    const review = await t.api.post('/api/reviews/request', { contact_id: contact.id });
    if (review.data?.error) check('review request error', review.data.error);
    const reviewPath = link(/\/r\/[\w.-]+/);
    expect(reviewPath).toBeTruthy();
    await page(reviewPath!);

    const course = (await t.api.post('/api/courses', { title: 'Basics', published: true })).data;
    const mod = (await t.api.post(`/api/courses/${course.id}/modules`, { title: 'Start' })).data;
    const lesson = (await t.api.post(`/api/courses/${course.id}/lessons`, { module_id: mod.id, title: 'Welcome', body: 'Hello' })).data;
    await t.api.patch(`/api/courses/${course.id}`, { status: 'published', published: true });
    await t.api.post(`/api/courses/${course.id}/enrollments`, { contact_id: contact.id });
    await page(`/portal/${loc}`);
    const login = (await t.api.post(`/api/courses/${course.id}/enrollments/${contact.id}/login-link`)).data;
    const authUrl = new URL(login.link ?? 'http://localhost' + link(/\/portal\/[^\s"]+token=[\w-]+/));
    await page(authUrl.pathname + authUrl.search);
    const auth = await t.api.raw(authUrl.pathname, { method: 'POST', redirect: 'manual', headers: form, body: `token=${authUrl.searchParams.get('token')}` });
    expect(auth.status).toBe(303);
    const cookie = auth.headers.get('set-cookie')!.split(';')[0]!;
    const base = `/portal/${loc}`;
    for (const p of ['', `/c/${course.slug}`, `/c/${course.slug}/${lesson.id}`, '/appointments', '/documents', '/community', '/community/profile', '/community/notifications']) {
      const res = await t.api.raw(base + p, { headers: { cookie } });
      check(`portal${p.replace(/[\w-]{16,}/g, '…')} ${res.status}`, await res.text());
    }
    await new Promise((r) => setTimeout(r, 300));
    for (const m of sent()) check('message', `${m.subject}\n${m.body}`);

    if (process.env.GERMAN_OUT) {
      writeFileSync(`${process.env.GERMAN_OUT}.member`, [...new Set(german)].join('\n'));
      writeFileSync(`${process.env.GERMAN_OUT}.member.all`, [...new Set(all)].join('\n'));
    }
    expect([...new Set(german)]).toEqual([]);
  });
});
