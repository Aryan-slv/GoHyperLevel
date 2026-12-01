import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { pipelinesModule } from '../server/modules/pipelines.js';

describe('German default pipeline names', () => {
  it('turns only untouched defaults into English and keeps the stage IDs', () => {
    const sql = pipelinesModule.migrations!.find(([n]) => n === '004-english-default-stages')![1] as string;
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE pipelines (id TEXT, name TEXT, stages TEXT)');
    const stages = (names: string[]) => JSON.stringify(names.map((name, i) => ({ id: `s${i}`, name })));
    const german = ['Neuer Lead', 'Kontaktiert', 'Termin gebucht', 'Angebot', 'Gewonnen'];
    const add = db.prepare('INSERT INTO pipelines VALUES (?, ?, ?)');
    add.run('a', 'Vertrieb', stages(german));
    add.run('b', 'Vertrieb', stages([...german, 'Nachfassen']));
    db.exec(sql);
    const row = (id: string) => db.prepare('SELECT name, stages FROM pipelines WHERE id = ?').get(id) as { name: string; stages: string };
    expect(row('a')).toEqual({ name: 'Sales', stages: stages(['New Lead', 'Contacted', 'Appointment Booked', 'Quote', 'Won']) });
    expect(row('b')).toEqual({ name: 'Vertrieb', stages: stages([...german, 'Nachfassen']) });
    db.close();
  });
});
