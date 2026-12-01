import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './helpers.js';
import { parseAmount } from '../server/services/record-import.js';

let t: Awaited<ReturnType<typeof startTestApp>>;
let pipeline: any;
beforeAll(async () => {
  t = await startTestApp();
  await t.setup();
  pipeline = (await t.api.get('/api/pipelines')).data[0];
  await t.api.post('/api/properties', { object: 'opportunity', label: 'Acres', type: 'number' });
  await t.api.post('/api/properties', { object: 'opportunity', label: 'County', type: 'text', required: true });
});
afterAll(async () => {
  await t.close();
});

const csv = (...lines: string[]) => lines.join('\n');
const deals = async () => (await t.api.get('/api/opportunities?status=all')).data;
const count = (table: string) => t.app.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;

describe('opportunity import', () => {
  const file = csv(
    'Opportunity ID,Opportunity Name,Contact Name,email,pipeline,stage,Lead Value,status,Acres,County',
    'ghlOpp000000001,Lot 1,Ann Lee,ann@example.test,Sales,Contacted,"$1,500.00",open,5,Travis',
    'ghlOpp000000002,Lot 2,Bob Ray,bob@example.test,Sales,New Lead,200,won,many,',
    'ghlOpp000000003,Lot 3,Cat Fox,cat@example.test,Sales,No Such Stage,1,open,1,Hays',
  );

  it('previews without writing anything: mapping, missing required fields, row problems', async () => {
    const before = [count('opportunities'), count('contacts')];
    const r = (await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: file, preview: true })).data;
    expect(r.mapping).toMatchObject({ 'Opportunity ID': 'id', 'Opportunity Name': 'name', email: 'contact_email', 'Lead Value': 'value', Acres: 'custom.acres', County: 'custom.county' });
    expect(r.missing_required).toEqual([]);
    expect([r.rows, r.created, r.updated, r.skipped, r.rows_missing_required]).toEqual([3, 2, 0, 1, 1]);
    expect(r.errors.map((e: any) => e.row)).toEqual([3, 3, 4]);
    expect([count('opportunities'), count('contacts')]).toEqual(before);
    // A required field whose column is not in the file (or is not mapped) is named.
    const without = (await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: file, preview: true, mapping: { County: '' } })).data;
    expect(without.missing_required).toEqual(['County']);
    expect((await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: csv('name', 'x'), preview: true })).data.missing_required).toEqual(['Kontakt (ID, E-Mail, Telefon oder Name)', 'County']);
  });

  it('creates, reports missing required values, then updates the same records by ID', async () => {
    const first = (await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: file })).data;
    expect([first.created, first.updated, first.skipped]).toEqual([2, 0, 1]);
    const [lot1] = (await deals()).filter((o: any) => o.name === 'Lot 1');
    expect(lot1).toMatchObject({ value: 1500, status: 'open', external_id: 'ghlOpp000000001', email: 'ann@example.test' });
    expect((await t.api.get(`/api/opportunities/${lot1.id}/properties`)).data.properties).toEqual({ acres: 5, county: 'Travis' });

    // The same file again changes nothing in number.
    const n = count('opportunities');
    const again = (await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: file })).data;
    expect([again.created, again.updated]).toEqual([0, 2]);
    expect(count('opportunities')).toBe(n);

    // Update by our own ID with only the columns to change; the rest stays.
    const upd = (await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: csv('ID,Lead Value,stage', `${lot1.id},2500,Appointment Booked`) })).data;
    expect([upd.created, upd.updated]).toEqual([0, 1]);
    const after = (await deals()).find((o: any) => o.id === lot1.id);
    expect(after).toMatchObject({ name: 'Lot 1', value: 2500, status: 'open', email: 'ann@example.test' });
    expect(pipeline.stages.find((s: any) => s.id === after.stage_id).name).toBe('Appointment Booked');
    expect((await t.api.get(`/api/opportunities/${lot1.id}/properties`)).data.properties).toEqual({ acres: 5, county: 'Travis' });
  });

  it('gives a new ID to rows without one, links by contact ID, and follows the mode', async () => {
    const ann = t.app.db.get<{ id: string }>(`SELECT id FROM contacts WHERE email = 'ann@example.test'`)!;
    const row = csv('name,contact_id,County', `Lot 9,${ann.id},Bell`);
    expect((await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: row, mode: 'update' })).data).toMatchObject({ created: 0, skipped: 1 });
    expect((await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: row, mode: 'create' })).data).toMatchObject({ created: 1 });
    const lot9 = (await deals()).find((o: any) => o.name === 'Lot 9');
    expect(lot9.id).toMatch(/^[A-Za-z0-9_-]{12,}$/);
    expect(lot9.contact_id).toBe(ann.id);
  });

  it('keeps the import name as the source and gives the tags to the contact, without automations', async () => {
    const r = await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: csv('name,contact_email,County', 'Lot 20,eve@example.test,Bell'), name: 'October list', tags: 'm24a, land' });
    expect(r.data).toMatchObject({ created: 1 });
    const lot = (await deals()).find((o: any) => o.name === 'Lot 20');
    expect(lot.source).toBe('October list');
    expect(lot.contact_tags.sort()).toEqual(['land', 'm24a']);
    expect(t.app.db.get<{ source: string }>(`SELECT source FROM contacts WHERE email = 'eve@example.test'`)!.source).toBe('October list');
  });

  it('takes notes and tags from the file onto the contact, once', async () => {
    const file = csv('name,contact_email,County,notes,tags', 'Lot 30,fay@example.test,Bell,Follow up required,"Important, Urgent"');
    await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: file });
    const lot = (await deals()).find((o: any) => o.name === 'Lot 30');
    const fay = t.app.db.get<{ id: string }>(`SELECT id FROM contacts WHERE email = 'fay@example.test'`)!;
    await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: csv('ID,notes', `${lot.id},Follow up required`) });
    expect(t.app.db.all('SELECT body FROM notes WHERE contact_id = ?', fay.id)).toEqual([{ body: 'Follow up required' }]);
    expect(lot.contact_tags.sort()).toEqual(['Important', 'Urgent']);
  });

  it('fills a custom field named like a built-in column from that column', async () => {
    const p = (await t.api.post('/api/properties', { object: 'opportunity', label: 'Opportunity Name', type: 'text', required: true })).data;
    const file = csv('opportunity name,contact_email,County', 'Lot 40,gil@example.test,Bell');
    expect((await t.api.post('/api/opportunities/import', { csv: file, preview: true })).data.missing_required).toEqual([]);
    await t.api.post('/api/opportunities/import', { csv: file });
    const lot = (await deals()).find((o: any) => o.name === 'Lot 40');
    expect((await t.api.get(`/api/opportunities/${lot.id}/properties`)).data.properties[p.key]).toBe('Lot 40');
    await t.api.del(`/api/properties/${p.id}`);
  });

  it('skips or re-homes rows whose pipeline or stage does not exist, with messages in the app language', async () => {
    const file = csv('name,contact_email,County,pipeline,stage', 'Lot 50,hal@example.test,Bell,W1X2Y3Z4A5B6C7D8E9F0,V1W2X3Y4Z5A6B7C8D9E0');
    const skipped = (await t.api.post('/api/opportunities/import', { csv: file, preview: true }, { 'x-pghl-lang': 'en' })).data;
    expect(skipped).toMatchObject({ created: 0, skipped: 1 });
    expect(skipped.errors[0].error).toBe('Pipeline “W1X2Y3Z4A5B6C7D8E9F0” does not exist');
    const moved = (await t.api.post('/api/opportunities/import', { csv: file, unknown_pipeline: 'default', pipeline_id: pipeline.id }, { 'x-pghl-lang': 'en' })).data;
    expect(moved).toMatchObject({ created: 1, skipped: 0 });
    expect(moved.errors.map((e: any) => e.error)).toEqual(['Pipeline “W1X2Y3Z4A5B6C7D8E9F0” does not exist – used “Sales”', 'Stage “V1W2X3Y4Z5A6B7C8D9E0” does not exist in pipeline “Sales” – used the default stage']);
    expect((await deals()).find((o: any) => o.name === 'Lot 50').stage_id).toBe(pipeline.stages[0].id);
  });

  it('treats "Owner" as data and only "assigned" as the team member', async () => {
    const file = csv('name,contact_email,County,assigned,Owner', 'Lot 60,ida@example.test,Bell,Sales Team,Texas Rite Hospital');
    const r = (await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: file, preview: true }, { 'x-pghl-lang': 'en' })).data;
    expect(r.mapping).toMatchObject({ assigned: 'assigned_to', Owner: '' });
    expect(r.kinds).toEqual({ assigned: 1 });
    expect(r.errors[0].error).toBe('“Sales Team” is not a team member – imported without anyone assigned');
    const prop = (await t.api.post('/api/properties', { object: 'opportunity', label: 'Owner', type: 'text' })).data;
    expect((await t.api.post('/api/opportunities/import', { csv: file, preview: true })).data.mapping.Owner).toBe(`custom.${prop.key}`);
    await t.api.del(`/api/properties/${prop.id}`);
  });

  it('reads an exported file back and updates instead of duplicating', async () => {
    const exported = await t.api.get('/api/opportunities/export.csv?status=all');
    const n = count('opportunities');
    const r = (await t.api.post('/api/opportunities/import', { required_rows: 'report', csv: exported.data })).data;
    expect([r.created, r.skipped]).toEqual([0, 0]);
    expect(count('opportunities')).toBe(n);
  });
});

describe('contact import with IDs', () => {
  it('updates by ID, keeps an unknown ID for the next run and reports missing required fields', async () => {
    await t.api.post('/api/properties', { object: 'contact', label: 'Region', type: 'text', required: true });
    const file = csv('Contact Id,First Name,Email', 'ghlCon000000001,Dan,dan@example.test');
    const preview = (await t.api.post('/api/contacts/import', { required_rows: 'report', csv: file, preview: true })).data;
    expect(preview.mapping).toMatchObject({ 'Contact Id': 'id' });
    expect(preview.missing_required).toEqual(['Region']);
    const first = (await t.api.post('/api/contacts/import', { required_rows: 'report', csv: file })).data;
    expect(first).toMatchObject({ created: 1, rows_missing_required: 1 });
    const dan = t.app.db.get<{ id: string; external_id: string }>(`SELECT id, external_id FROM contacts WHERE email = 'dan@example.test'`)!;
    expect(dan.external_id).toBe('ghlCon000000001');

    for (const ref of [dan.id, 'ghlCon000000001']) {
      const r = (await t.api.post('/api/contacts/import', { required_rows: 'report', csv: csv('ID,Email,Region', `${ref},dan.new@example.test,South`) })).data;
      expect(r).toMatchObject({ created: 0, updated: 1 });
    }
    expect(t.app.db.get<{ email: string; first_name: string }>('SELECT email, first_name FROM contacts WHERE id = ?', dan.id)).toEqual({ email: 'dan.new@example.test', first_name: 'Dan' });
    const exported = await t.api.get('/api/contacts/export.csv');
    const n = count('contacts');
    expect((await t.api.post('/api/contacts/import', { required_rows: 'report', csv: exported.data })).data.created).toBe(0);
    expect(count('contacts')).toBe(n);
  });

  it('reads amounts as spreadsheets write them', () => {
    expect([parseAmount('$1,500.00'), parseAmount('1.500,50 €'), parseAmount('1500'), parseAmount('1,500'), parseAmount('abc')]).toEqual([1500, 1501, 1500, 1500, undefined]);
  });
});
