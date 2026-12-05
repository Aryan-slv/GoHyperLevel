/**
 * A small, entirely fictional English demo: one US land business with contacts, deals, tasks, appointments, inbox
 * threads, invoices and tickets. Names are invented, e-mail addresses use example.com, phone numbers 555-01xx.
 *
 *   npm run demo:seed:en                        # into ./data/english-demo (must be empty)
 *   PGHL_DATA_DIR=./data/english-demo PGHL_CONTENT_LANG=en npm run dev
 *
 * Sign in with the demo login of server/services/demo-seed.ts. Nothing is sent: outgoing connections are blocked.
 * ponytail: covers the daily pages only; the full German showcase stays in `npm run demo:seed`.
 */
import { resolve } from 'node:path';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/core/app.js';
import type { Ctx, User } from '../server/core/http.js';
import { hashPassword, id, now } from '../server/core/util.js';
import { createLocation } from '../server/modules/core.js';
import { MODULES } from '../server/modules/index.js';
import { DEMO_EMAIL_DEFAULT, DEMO_PASSWORD_DEFAULT } from '../server/services/demo-seed.js';
import { receiveMessage, sendToContact } from '../server/services/messaging.js';
import { installOutboundGuard, uninstallOutboundGuard } from '../server/services/outbound-guard.js';
import { callRoute } from '../server/services/route-call.js';

const dataDir = resolve(process.argv[2] ?? './data/english-demo');
const instance = createApp({ ...loadConfig({ ...process.env, PGHL_DATA_DIR: dataDir, PGHL_CONTENT_LANG: 'en', PGHL_DEMO_MODE: '0' }), tickMs: 0 }, MODULES);
const { app } = instance;
if (app.db.get('SELECT id FROM users LIMIT 1')) {
  console.error(`${dataDir} already holds data. Delete the folder or pass another one.`);
  await instance.close();
  process.exit(1);
}

const NAME = 'Prairie Land Co. (Demo)';
const userId = id();
app.db.insert('users', { id: userId, email: DEMO_EMAIL_DEFAULT, name: 'Alex Demo', password_hash: hashPassword(DEMO_PASSWORD_DEFAULT), role: 'admin', locations: [], created_at: now() });
app.db.run('INSERT INTO user_prefs (user_id, data, updated_at) VALUES (?, ?, ?)', userId, JSON.stringify({ asked: true }), now());
const me: User = { id: userId, email: DEMO_EMAIL_DEFAULT, name: 'Alex Demo', role: 'admin', locations: [], permissions: null };
const L: string = createLocation(app.db, NAME, 'America/Chicago', { email: 'hello@example.com', phone: '+12025550100', address: '100 Main Street, Springfield, USA', website: 'https://prairie-land.example' }).id;

const failed: string[] = [];
const call = async <T = any>(method: string, path: string, body: Record<string, any> = {}, locationId = L): Promise<T | undefined> => {
  const ctx = {
    req: { headers: { 'user-agent': 'demo-seed' }, socket: { remoteAddress: '127.0.0.1' } }, res: {}, method: 'GET', url: new URL('http://local/'), path: '/',
    params: {}, query: new URLSearchParams(), body: {}, rawBody: '', user: me, locationId, viaApiKey: false, via: 'session', ip: '127.0.0.1', cookies: {}, setCookie() {}, demoSeed: true,
  } as unknown as Ctx;
  try {
    return (await callRoute(app, ctx, method, path, body, { locationId })) as T;
  } catch (e) {
    failed.push(`${method} ${path}: ${(e as Error).message}`);
    return undefined;
  }
};
const at = (days: number, hour: number) => {
  const t = new Date(Date.now() + days * 864e5);
  t.setUTCHours(hour + 6, 0, 0, 0); // the hour in Chicago (winter time)
  return t.toISOString();
};

installOutboundGuard();
try {
  await call('PATCH', '/api/agency/branding', { name: 'HyperLevel Demo', color: '#2563eb', login_title: 'HyperLevel – Live Demo', login_text: 'Everything here is made up.' }, '');

  const tags: [string, string][] = [['Seller', '#2563eb'], ['Buyer', '#16a34a'], ['Motivated', '#dc2626'], ['Follow up', '#d97706']];
  for (const [name, color] of tags) {
    const t = await call('POST', '/api/tags', { name });
    if (t?.id) await call('PATCH', `/api/tags/${t.id}`, { color });
  }

  const first = ['Olivia', 'Liam', 'Emma', 'Noah', 'Ava', 'Mason', 'Sophia', 'Ethan', 'Grace', 'Lucas', 'Harper', 'Owen', 'Chloe', 'Wyatt', 'Nora', 'Caleb', 'Ruby', 'Henry', 'Violet', 'Jack'];
  const last = ['Carter', 'Bennett', 'Hayes', 'Brooks', 'Reed', 'Foster', 'Sullivan', 'Parker', 'Walsh', 'Dawson'];
  const sources = ['Direct mail', 'Website', 'Referral', 'Cold call', 'Facebook'];
  const contacts: any[] = [];
  for (let i = 0; i < 40; i++) {
    const f = first[i % first.length]!;
    const l = last[(i * 3 + Math.floor(i / 10)) % last.length]!;
    const c = await call('POST', '/api/contacts', {
      first_name: f, last_name: l, email: `${f}.${l}${i}@example.com`.toLowerCase(), phone: `+1202555${String(101 + i).padStart(4, '0')}`,
      company: i % 7 === 0 ? `${l} Family Trust` : '', tags: [tags[i % 2]![0], ...(i % 3 === 0 ? [tags[2 + (i % 2)]![0]] : [])], source: sources[i % sources.length],
    });
    if (c?.id) contacts.push(c);
  }
  const contact = (i: number) => contacts[i % contacts.length];
  await call('POST', '/api/smart-lists', { name: 'Motivated sellers', filter: { q: '', tags: ['Motivated'] } });
  for (const [i, [title, body, color]] of [
    ['Timing', 'Wants to close before spring. Best reached in the morning.', 'yellow'],
    ['Referral', 'Found us through a neighbor who sold last year.', 'green'],
    ['Access', 'The parcel has road access on the north side only.', 'blue'],
    ['Back taxes', 'Two years of property tax are unpaid. Check with the county.', 'red'],
  ].entries())
    await call('POST', '/api/notes', { contact_id: contact(i * 4).id, title, body, color, pinned: i === 0 });

  const pipe = (await call<any[]>('GET', '/api/pipelines'))?.[0];
  const parcels = ['5 acres, Cedar Ridge', '12 acres, Mill Creek', '40 acres, North Pasture', '2.5 acres, Lakeview Road', '18 acres, Stony Hollow', '7 acres, County Road 9', '25 acres, Willow Bend', '1 acre, Depot Street', '60 acres, High Meadow', '10 acres, Fox Run'];
  for (let i = 0; pipe && i < 24; i++) {
    const o = await call('POST', '/api/opportunities', { contact_id: contact(i).id, pipeline_id: pipe.id, stage_id: pipe.stages[i % pipe.stages.length].id, name: parcels[i % parcels.length], value: 8000 + ((i * 7919) % 90) * 1000, source: sources[i % sources.length] });
    if (o?.id && i % 6 === 5) await call('PATCH', `/api/opportunities/${o.id}`, { status: 'won' });
    if (o?.id && i % 11 === 10) await call('PATCH', `/api/opportunities/${o.id}`, { status: 'lost', lost_reason: 'Price too far apart' });
  }

  for (const [i, [title, due]] of ([
    ['Follow up on the offer', -2], ['Call back about the title report', 0], ['Pull county records', 1], ['Review the purchase agreement', 3], ['Schedule the site visit', 5], ['Order a boundary survey', 8], ['Send the monthly seller update', -1], ['Check back taxes', 12],
  ] as [string, number][]).entries()) {
    const t = await call('POST', '/api/tasks', { title, contact_id: contact(i + 2).id, due_at: at(due, 9 + (i % 7)) });
    if (t?.id && i === 6) await call('PATCH', `/api/tasks/${t.id}`, { done: true });
  }

  const cals: any[] = [];
  for (const [name, duration, description] of [['Seller call', 30, 'A first call about your land.'], ['Site visit', 60, 'We walk the parcel together.']] as const) {
    const c = await call('POST', '/api/calendars', { name, duration, description });
    if (!c?.id) continue;
    // the built-in texts of a new calendar are German
    await call('PATCH', `/api/calendars/${c.id}`, {
      settings: {
        confirmation_subject: 'Appointment confirmed: {{calendar.name}}',
        confirmation_body: 'Hello {{contact.first_name|there}},\n\nyour appointment “{{calendar.name}}” on {{appointment.start_text}} is confirmed.\n\nManage or cancel it: {{appointment.manage_url}}\n\n{{location.name}}',
        reminder_subject: 'Reminder: {{calendar.name}} on {{appointment.start_text}}',
        reminder_body: 'Hello {{contact.first_name|there}},\n\na quick reminder of your appointment on {{appointment.start_text}}.\n\nCancel or move it: {{appointment.manage_url}}',
      },
    });
    cals.push(c);
  }
  for (let d = -10, n = 0; cals.length && d <= 14; d++) {
    if ([0, 6].includes(new Date(at(d, 12)).getDay()) || d === 0) continue;
    const a = await call('POST', '/api/appointments', { calendar_id: cals[n % cals.length].id, contact_id: contact(n + 1).id, start: at(d, 9 + (n % 7)), force: true });
    if (a?.id && d < 0) await call('PATCH', `/api/appointments/${a.id}`, { status: n % 5 === 4 ? 'noshow' : 'showed' });
    n++;
  }

  const threads: [string, 'email' | 'sms', string, string?][] = [
    ['Your letter about my land', 'email', 'I got your letter about the parcel on County Road 9. What would you offer for it?', 'Thanks for reaching out. Could we set up a short call this week to talk about the parcel?'],
    ['Call back', 'sms', 'Can you call me after 2 pm?', 'Sure, I will call you this afternoon.'],
    ['Survey', 'email', 'Do you need a new survey, or is the one from 2015 enough?'],
    ['Closing date', 'sms', 'Is Friday still good for closing?', 'Yes, Friday works. The title company will confirm the time.'],
    ['Interested in buying', 'email', 'Is the 12 acres at Mill Creek still available? Does it have power at the road?', 'It is still available. Power runs along the road on the east side.'],
    ['Taxes', 'sms', 'I am behind on the taxes. Can you still buy it?'],
    ['Thank you', 'email', 'Everything went smoothly. Thank you for making this easy.'],
    ['Documents', 'email', 'I attached the deed. Please let me know if anything is missing.', 'Got it. We will review the deed and come back to you.'],
    ['Price', 'sms', 'That number is lower than I hoped. Is there any room?'],
    ['Site visit', 'sms', 'Running ten minutes late for the walk-through.', 'No problem, see you there.'],
  ];
  for (const [i, [subject, channel, body, reply]] of threads.entries()) {
    const c = contact(i * 3 + 1);
    receiveMessage(app, L, { channel, from: channel === 'email' ? c.email : c.phone, subject, body, name: `${c.first_name} ${c.last_name}` });
    if (reply) await sendToContact(app, L, { contactId: c.id, channel, subject: `Re: ${subject}`, body: `Hi ${c.first_name},\n\n${reply}\n\nBest regards\n${NAME}`, userId });
  }

  for (const [i, [name, description, price_cents]] of ([['Land parcel deposit', 'Refundable deposit to reserve a parcel', 100000], ['Monthly land payment', 'Owner-financed installment', 35000], ['Document fee', 'Preparation of closing documents', 25000]] as const).entries()) {
    const p = await call('POST', '/api/products', { name, description, price_cents, tax_rate: 0 });
    for (let j = 0; p?.id && j < 3; j++) {
      const inv = await call('POST', '/api/invoices', { contact_id: contact(i * 3 + j + 1).id, title: name, items: [{ name, qty: 1, price_cents, tax_rate: 0 }], issued_at: at(-20 + j * 5, 9), due_at: at(-6 + j * 8, 12) });
      if (inv?.id && j < 2) await call('PATCH', `/api/invoices/${inv.id}`, { status: 'sent' });
    }
  }

  for (const [i, [subject, description, priority]] of [['Cannot open my payment link', 'The link in the last email shows an error.', 'hoch'], ['Question about the deed', 'When will the recorded deed arrive?', 'normal'], ['Change of address', 'I moved. Please update my mailing address.', 'niedrig']].entries())
    await call('POST', '/api/tickets', { subject, description, priority, contact_id: contact(i + 5).id });
} finally {
  uninstallOutboundGuard();
  const count = (t: string) => Number(app.db.get(`SELECT COUNT(*) n FROM ${t}`)?.n ?? 0);
  console.log(`English demo data in ${dataDir}: ${count('contacts')} contacts, ${count('opportunities')} deals, ${count('appointments')} appointments, ${count('messages')} messages, ${count('invoices')} invoices, ${count('tickets')} tickets`);
  for (const f of failed) console.log(`  skipped ${f}`);
  await instance.close();
}
