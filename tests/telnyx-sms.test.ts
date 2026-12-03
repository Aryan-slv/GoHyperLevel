import { generateKeyPairSync, sign } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

/** Telnyx as SMS provider: sending, signed inbound and delivery webhooks – against a stand-in for the Telnyx API. */

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const rawPublic = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64');
const sent: any[] = [];
const json = (d: unknown) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });

let t: Awaited<ReturnType<typeof startTestApp>>;
beforeAll(async () => {
  t = await startTestApp();
  t.app.services.channelFetch = async (url: string, init: RequestInit = {}) => {
    if (String(url).endsWith('/v2/balance')) return json({ data: { balance: '9.50', currency: 'USD' } });
    sent.push({ url: String(url), body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).authorization });
    return json({ data: { id: 'msg-1', to: [{ status: 'queued' }] } });
  };
  await t.setup();
});
afterAll(() => t?.close());

describe('Telnyx SMS', () => {
  it('sends, takes signed delivery reports and replies, refuses unsigned ones', async () => {
    const saved = (await t.api.put('/api/settings/channels/sms/telnyx', { api_key: 'KEY0123456789abcdefghij_test', public_key: rawPublic, from: '+13125550100', activate: true })).data;
    expect(saved.configured).toBe(true);
    expect((await t.api.post('/api/settings/channels/sms/telnyx/test', {})).data.info).toBe('Balance 9.50 USD');

    const contact = (await t.api.post('/api/contacts', { first_name: 'Ada', phone: '+13125550111' })).data;
    const msg = (await t.api.post('/api/messages', { contact_id: contact.id, channel: 'sms', body: 'Hi' })).data;
    expect(sent[0]).toEqual({ url: 'https://api.telnyx.com/v2/messages', auth: 'Bearer KEY0123456789abcdefghij_test', body: { from: '+13125550100', to: '+13125550111', text: 'Hi' } });

    const path = new URL(saved.webhook_url).pathname;
    const hook = (data: unknown, key = privateKey) => {
      const body = JSON.stringify({ data });
      const ts = String(Math.floor(Date.now() / 1000));
      return t.api.raw(path, { method: 'POST', body, headers: { 'content-type': 'application/json', 'telnyx-timestamp': ts, 'telnyx-signature-ed25519': sign(null, Buffer.from(`${ts}|${body}`), key).toString('base64') } });
    };
    const delivered = { event_type: 'message.finalized', payload: { id: 'msg-1', to: [{ status: 'delivered' }] } };
    expect((await hook(delivered, generateKeyPairSync('ed25519').privateKey)).status).toBe(401);
    expect((await hook(delivered)).status).toBe(200);
    expect(t.app.db.get('SELECT status FROM messages WHERE id = ?', msg.id)!.status).toBe('delivered');

    const reply = { event_type: 'message.received', payload: { id: 'in-1', from: { phone_number: '+13125550111' }, to: [{ phone_number: '+13125550100' }], text: 'Yes' } };
    await hook(reply);
    await hook(reply); // Telnyx retries: stored once
    expect(t.app.db.all("SELECT body, contact_id FROM messages WHERE direction = 'in'")).toEqual([{ body: 'Yes', contact_id: contact.id }]);
  });
});
