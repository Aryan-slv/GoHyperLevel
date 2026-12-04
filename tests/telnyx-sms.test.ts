import { generateKeyPairSync, sign } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';

/** Telnyx as SMS provider: sending, signed inbound and delivery webhooks – against a stand-in for the Telnyx API. */

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const rawPublic = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64');
const sent: any[] = [];
let msgCounter = 0;
const json = (d: unknown) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });

let t: Awaited<ReturnType<typeof startTestApp>>;
beforeAll(async () => {
  t = await startTestApp();
  t.app.services.channelFetch = async (url: string, init: RequestInit = {}) => {
    if (String(url).endsWith('/v2/balance')) return json({ data: { balance: '9.50', currency: 'USD' } });
    sent.push({ url: String(url), body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).authorization });
    return json({ data: { id: `msg-${++msgCounter}`, to: [{ status: 'queued' }] } });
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

describe('Phase 3: Telnyx MMS, delivery_unconfirmed, opt-out, loop guard, reply route', () => {
  it('downloads inbound MMS media, handles delivery_unconfirmed, STOP/START, 40300, and reply routing', async () => {
    const saved = (await t.api.put('/api/settings/channels/sms/telnyx', { api_key: 'KEY0123456789abcdefghij_test', public_key: rawPublic, from: '+13125550100', activate: true })).data;
    const path = new URL(saved.webhook_url).pathname;
    const hook = (data: unknown) => {
      const body = JSON.stringify({ data });
      const ts = String(Math.floor(Date.now() / 1000));
      return t.api.raw(path, { method: 'POST', body, headers: { 'content-type': 'application/json', 'telnyx-timestamp': ts, 'telnyx-signature-ed25519': sign(null, Buffer.from(`${ts}|${body}`), privateKey).toString('base64') } });
    };

    const inboundEvents: any[] = [];
    t.app.events.on('*', (e) => {
      if (e.type === 'message.inbound') inboundEvents.push(e);
    });

    (t.app.services as any).smsFetch = async (url: string) => {
      expect(url).toContain('s3.amazonaws.com');
      return new Response(Buffer.from('fake-png-bytes'), { status: 200, headers: { 'content-type': 'image/png' } });
    };

    // 1. Inbound MMS to a second number (+13125550200) -> downloaded & reply route stored
    const mmsRes = await hook({
      event_type: 'message.received',
      payload: {
        id: 'in-mms-1',
        from: { phone_number: '+13125550199' },
        to: [{ phone_number: '+13125550200' }],
        text: 'See photo',
        media: [{ url: 'https://s3.amazonaws.com/telnyx-mms/photo.png', content_type: 'image/png' }],
      },
    });
    expect(mmsRes.status).toBe(200);
    await (t.app.services as any).smsMediaDrain?.();
    const mediaRow = t.app.db.get('SELECT * FROM sms_media WHERE location_id = ?', t.api.location)!;
    expect(mediaRow).toBeTruthy();
    const fetchedMedia = await t.api.get(`/api/sms/media/${mediaRow.id}`);
    expect(fetchedMedia.status).toBe(200);
    expect(fetchedMedia.data).toBe('fake-png-bytes');

    // 2. Reply goes from the number the contact wrote to (+13125550200)
    sent.length = 0;
    const c = t.app.db.get('SELECT * FROM contacts WHERE phone = ?', '+13125550199')!;
    const outMsg = (await t.api.post('/api/messages', { contact_id: c.id, channel: 'sms', body: 'Got it' })).data;
    expect(sent[0].body.from).toBe('+13125550200');

    // 3. delivery_unconfirmed status mapped
    const outProv = t.app.db.get<{ provider_id: string }>('SELECT provider_id FROM messages WHERE id = ?', outMsg.id)!.provider_id;
    await hook({ event_type: 'message.finalized', payload: { id: outProv, to: [{ status: 'delivery_unconfirmed' }], errors: [{ code: '40001', title: 'Unconfirmed' }] } });
    expect(t.app.db.get('SELECT status, error FROM messages WHERE id = ?', outMsg.id)).toMatchObject({ status: 'delivery_unconfirmed', error: '40001 Unconfirmed' });

    // 4. STOP sets dnd=1 + skipAutoReply, START clears dnd=0 + skipAutoReply
    await hook({ event_type: 'message.received', payload: { id: 'in-stop-1', from: { phone_number: '+13125550199' }, to: [{ phone_number: '+13125550200' }], text: 'STOP', autoresponse_type: 'STOP' } });
    expect(t.app.db.get('SELECT dnd FROM contacts WHERE id = ?', c.id)!.dnd).toBe(1);
    expect(inboundEvents.at(-1)?.data?.skipAutoReply).toBe(true);

    await hook({ event_type: 'message.received', payload: { id: 'in-start-1', from: { phone_number: '+13125550199' }, to: [{ phone_number: '+13125550200' }], text: 'START', autoresponse_type: 'START' } });
    expect(t.app.db.get('SELECT dnd FROM contacts WHERE id = ?', c.id)!.dnd).toBe(0);
    expect(inboundEvents.at(-1)?.data?.skipAutoReply).toBe(true);

    // 5. Outbound MMS size limit (600 KB) & 40300 opt-out
    const { sendSms } = await import('../server/services/sms-providers.js');
    await expect(
      sendSms('telnyx', { secrets: { api_key: 'KEY_test' }, config: { from: '+13125550100' } }, '+13125550199', 'pic', t.app.services.channelFetch as any, undefined, {
        mediaUrls: ['https://example.com/big.jpg'],
        mediaSizes: [700 * 1024],
      }),
    ).rejects.toThrow('600 KB');

    const msg2 = (await t.api.post('/api/messages', { contact_id: c.id, channel: 'sms', body: 'Another' })).data;
    expect(msg2.id).toBeTruthy();
    const msg2Prov = t.app.db.get<{ provider_id: string }>('SELECT provider_id FROM messages WHERE id = ?', msg2.id)!.provider_id;
    await hook({ event_type: 'message.finalized', payload: { id: msg2Prov, to: [{ status: 'sending_failed' }], errors: [{ code: '40300', title: 'Unsubscribed' }] } });
    expect(t.app.db.get('SELECT dnd FROM contacts WHERE id = ?', c.id)!.dnd).toBe(1);
  });
});
