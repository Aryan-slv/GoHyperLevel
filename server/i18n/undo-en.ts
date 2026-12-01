/**
 * Translates server-generated undo journal entries, diffs, and conflict errors into English when `x-pghl-lang` is `en`.
 */

const ENTITY_NOUN: Record<string, string> = {
  Kontakt: 'Contact',
  Kontakte: 'Contacts',
  Aufgabe: 'Task',
  Aufgaben: 'Tasks',
  Deal: 'Deal',
  Deals: 'Deals',
  Firma: 'Company',
  Firmen: 'Companies',
  Automation: 'Automation',
  Automationen: 'Automations',
  Notiz: 'Note',
  Termin: 'Appointment',
  Konversation: 'Conversation',
  Entwurf: 'Draft',
  Ticket: 'Ticket',
  Produkt: 'Product',
  Rechnungsentwurf: 'Invoice draft',
  Formular: 'Form',
  Funnel: 'Funnel',
  Seite: 'Page',
  Tag: 'Tag',
  'Eigenes Feld': 'Custom field',
  Pipeline: 'Pipeline',
  'Wiki-Seite': 'Wiki page',
  Canvas: 'Canvas',
  Custom: 'Custom',
  'Custom Value': 'Custom value',
  'Tag-Kategorie': 'Tag category',
  'Blockierter Absender': 'Blocked sender',
  'Gesprächsleitfaden': 'Call script',
};

const VERB_EN: Record<string, string> = {
  geändert: 'updated',
  gelöscht: 'deleted',
  angelegt: 'created',
  erstellt: 'created',
  wiederhergestellt: 'restored',
  verschoben: 'moved',
  erledigt: 'completed',
  aktiviert: 'activated',
  deaktiviert: 'deactivated',
  'Status geändert': 'status changed',
  'Tags geändert': 'tags changed',
  'Nicht-stören geändert': 'do-not-disturb updated',
  zusammengeführt: 'merged',
  'als gewonnen markiert': 'marked as won',
  'als verloren markiert': 'marked as lost',
  'wieder geöffnet': 'reopened',
  abgesagt: 'canceled',
  'als erschienen markiert': 'marked as showed',
  'als nicht erschienen markiert': 'marked as no-show',
  bestätigt: 'confirmed',
  geschlossen: 'closed',
  'als gelöst markiert': 'marked as resolved',
};

const FIELD_EN: Record<string, string> = {
  'Nicht stören': 'Do not disturb',
  Titel: 'Title',
  Name: 'Name',
  Beschreibung: 'Description',
  Status: 'Status',
  'E-Mail': 'Email',
  Telefon: 'Phone',
  'Fällig am': 'Due on',
  Notizen: 'Notes',
  Vorname: 'First name',
  Nachname: 'Last name',
  Firma: 'Company',
  Adresse: 'Address',
  Ort: 'City',
  PLZ: 'Postal code',
  Land: 'Country',
  Webseite: 'Website',
  Betrag: 'Amount',
  Wert: 'Value',
  Währung: 'Currency',
  Phase: 'Stage',
  Zuständig: 'Owner',
  Tags: 'Tags',
  Erledigt: 'Done',
  Aktiv: 'Active',
  Priorität: 'Priority',
  Quelle: 'Source',
  Betreff: 'Subject',
};

const VAL_EN: Record<string, string> = {
  ja: 'yes',
  nein: 'no',
  aktiv: 'active',
  inaktiv: 'inactive',
  Entwurf: 'Draft',
  offen: 'open',
  gewonnen: 'won',
  verloren: 'lost',
  erledigt: 'done',
};

export function translateUndoLabel(label: string): string {
  if (!label) return label;
  if (label.startsWith('Rückgängig: ')) return `Undo: ${translateUndoLabel(label.slice('Rückgängig: '.length))}`;
  if (label.startsWith('Wiederholt: ')) return `Redone: ${translateUndoLabel(label.slice('Wiederholt: '.length))}`;

  const tagAdd = /^Tag „([\s\S]+?)“ hinzugefügt$/.exec(label);
  if (tagAdd) return `Tag “${tagAdd[1]}” added`;
  const tagRem = /^Tag „([\s\S]+?)“ entfernt$/.exec(label);
  if (tagRem) return `Tag “${tagRem[1]}” removed`;

  const m = /^([^„]+?) „([\s\S]+)“ ([^„]+)$/.exec(label);
  if (m) {
    const noun = ENTITY_NOUN[m[1].trim()] ?? m[1].trim();
    const verb = VERB_EN[m[3].trim()] ?? m[3].trim();
    return `${noun} “${m[2]}” ${verb}`;
  }
  const m2 = /^(\d+) ([^„]+?) ([^„]+)$/.exec(label);
  if (m2) {
    const noun = ENTITY_NOUN[m2[2].trim()] ?? m2[2].trim();
    const verb = VERB_EN[m2[3].trim()] ?? m2[3].trim();
    return `${m2[1]} ${noun} ${verb}`;
  }
  return label;
}

export const translateUndoField = (l: string) => FIELD_EN[l] ?? l;
export const translateUndoValue = (v: string) => VAL_EN[v] ?? v;

export function translateUndoEntry<T extends Record<string, any>>(e: T): T {
  return {
    ...e,
    label: typeof e.label === 'string' ? translateUndoLabel(e.label) : e.label,
    changes: Array.isArray(e.changes)
      ? e.changes.map((c: any) => ({
          ...c,
          l: translateUndoField(String(c.l ?? '')),
          from: translateUndoValue(String(c.from ?? '')),
          to: translateUndoValue(String(c.to ?? '')),
        }))
      : e.changes,
  };
}

export function translateConflictMessage(msg: string): string {
  const m = /^„([\s\S]+)“ wurde seit dieser Änderung erneut geändert – trotzdem wiederherstellen\?$/.exec(msg);
  if (m) return `“${translateUndoLabel(m[1])}” has been changed again since this edit – restore anyway?`;
  if (msg === 'Diese Änderung lässt sich nicht rückgängig machen') return 'This change can no longer be undone';
  return msg;
}

export function translateUndoPreview<T extends Record<string, any>>(pv: T): T {
  if (!pv || typeof pv !== 'object') return pv;
  const mapDiff = (arr: any[]) =>
    arr.map((d) => ({
      ...d,
      label: translateUndoField(String(d.label ?? '')),
      entry: translateUndoValue(String(d.entry ?? '')),
      now: translateUndoValue(String(d.now ?? '')),
      restore: translateUndoValue(String(d.restore ?? '')),
    }));
  return {
    ...pv,
    ...(Array.isArray(pv.diff) ? { diff: mapDiff(pv.diff) } : {}),
    ...(Array.isArray(pv.conflicts)
      ? {
          conflicts: pv.conflicts.map((c: any) => ({
            ...c,
            label: typeof c.label === 'string' ? translateUndoLabel(c.label) : c.label,
            ...(Array.isArray(c.diff) ? { diff: mapDiff(c.diff) } : {}),
          })),
        }
      : {}),
  };
}
