import { useT } from '../i18n';
import { useState } from 'react';
import { Icon } from '../icons';
import { api, currentLocation } from '../api';
import { readCsvFile } from '../csv-file';
import { act, Badge, Check, confirmAsk, Empty, Field, Input, Link, Modal, navigate, PageHead, pressable, Select, Spinner, Tabs, Textarea, useLoad } from '../ui';
import { TYPE_LABELS, objIcon, refreshAssocTypes, useAssocTypes } from './ObjectKit';

/**
 * Eigenschaften (like HubSpot's property settings): custom properties of contacts (the existing
 * custom fields), companies, deals and custom objects in one place, with groups and the
 * association labels of each object.
 */

function PropertyModal({ object, prop, groups, contact, onClose, onSaved }: { object: string; prop?: any; groups: any[]; contact: boolean; onClose: () => void; onSaved: () => void }) {
  const t = useT('panels');
  const [p, setP] = useState<any>(
    prop
      ? { ...prop, options: (prop.options ?? []).join('\n') }
      : { label: '', key: '', type: 'text', options: '', group_key: '', description: '', required: false, unique: false },
  );
  const types = contact ? ['text', 'textarea', 'number', 'date', 'select', 'checkbox', 'email', 'phone', 'url'] : Object.keys(TYPE_LABELS);
  const save = async () => {
    const body = { object, label: p.label, ...(prop ? {} : { key: p.key || undefined }), type: p.type, options: String(p.options).split(/\n|,/).map((o: string) => o.trim()).filter(Boolean), group_key: p.group_key, description: p.description, required: p.required, unique: p.unique };
    const r = await act(() => (prop ? api.patch(`/api/properties/${prop.id}`, body) : api.post('/api/properties', body)), t('Gespeichert'));
    if (r) onSaved();
  };
  return (
    <Modal title={prop ? `Eigenschaft „${prop.label}“` : t('Neue Eigenschaft')} onClose={onClose} footer={<button className="btn" disabled={!p.label.trim()} onClick={save}>{t('Speichern')}</button>}>
      <div className="grid2">
        <Field label={t('Bezeichnung *')} tour="prop-label">
          <Input value={p.label} onChange={(v) => setP({ ...p, label: v })} autoFocus placeholder={t('z. B. Vertragsende')} />
        </Field>
        <Field label={t('Interner Name')} hint={prop ? t('Lässt sich nicht mehr ändern') : t('Leer = aus der Bezeichnung')}>
          <Input value={p.key} onChange={(v) => setP({ ...p, key: v })} disabled={!!prop} placeholder="vertragsende" className="mono" />
        </Field>
        <Field label={t('Typ')} tour="prop-type">
          <Select value={p.type} onChange={(v) => setP({ ...p, type: v })} options={types.map((t) => [t, TYPE_LABELS[t]] as [string, string])} />
        </Field>
        <Field label={t('Gruppe')} tour="prop-group">
          <Select value={p.group_key} onChange={(v) => setP({ ...p, group_key: v })} placeholder={t('ohne Gruppe')} options={groups.map((g) => [g.key, g.label] as [string, string])} />
        </Field>
      </div>
      {(p.type === 'select' || p.type === 'multiselect') && (
        <Field label={t('Optionen (eine pro Zeile)')}>
          <Textarea value={p.options} onChange={(v) => setP({ ...p, options: v })} rows={4} placeholder={'Bronze\nSilber\nGold'} />
        </Field>
      )}
      <Field label={t('Beschreibung')} hint={t('Erscheint als Hilfe unter dem Feld')}>
        <Input value={p.description} onChange={(v) => setP({ ...p, description: v })} />
      </Field>
      {!contact && (
        <div className="row">
          <Check checked={p.required} onChange={(v) => setP({ ...p, required: v })} label={t('Pflichtfeld')} />
          {!['checkbox', 'multiselect', 'textarea', 'file'].includes(p.type) && <Check checked={p.unique} onChange={(v) => setP({ ...p, unique: v })} label={t('Eindeutig (keine zwei Datensätze mit gleichem Wert)')} />}
        </div>
      )}
      {contact && <p className="muted small">{t('Kontakt-Eigenschaften sind die eigenen Felder der Kontakte – Platzhalter')}{' '}{'{{contact.custom.<interner name>}}'}.</p>}
    </Modal>
  );
}

function GroupModal({ object, group, onClose, onSaved }: { object: string; group?: any; onClose: () => void; onSaved: () => void }) {
  const t = useT('panels');
  const [label, setLabel] = useState(group?.label ?? '');
  return (
    <Modal
      title={group ? t('Gruppe umbenennen') : t('Neue Gruppe')}
      onClose={onClose}
      footer={
        <button
          className="btn"
          disabled={!label.trim()}
          onClick={async () => (await act(() => (group ? api.patch(`/api/property-groups/${group.id}`, { label }) : api.post('/api/property-groups', { object, label })), t('Gespeichert'))) && onSaved()}
        >
          {t('Speichern')}
        </button>
      }
    >
      <Field label="Name">
        <Input value={label} onChange={setLabel} autoFocus placeholder={t('z. B. Vertrieb')} />
      </Field>
    </Modal>
  );
}

function ExportPropertiesModal({ object, objects, onClose }: { object: string; objects: any[]; onClose: () => void }) {
  const t = useT('panels');
  const [scope, setScope] = useState(object);
  const [format, setFormat] = useState<'json' | 'csv'>('json');
  const currentPlural = objects.find((o) => o.key === object)?.plural ?? object;
  const href = `/api/properties/export?object=${encodeURIComponent(scope)}&format=${format}&locationId=${encodeURIComponent(currentLocation())}`;
  return (
    <Modal
      title={t('Eigenschaften exportieren')}
      onClose={onClose}
      footer={
        <a className="btn" href={href} download onClick={onClose}>
          <Icon name="download" />{' '}{t('Herunterladen')}
        </a>
      }
    >
      <div className="grid2">
        <Field label={t('Umfang')}>
          <Select value={scope} onChange={setScope} options={[[object, currentPlural], ['all', t('Alle Objekte')]]} />
        </Field>
        <Field label={t('Format')}>
          <Select value={format} onChange={(v) => setFormat(v === 'csv' ? 'csv' : 'json')} options={[['json', t('JSON (Gruppen, Typen und Optionen)')], ['csv', t('CSV (Tabelle)')]]} />
        </Field>
      </div>
    </Modal>
  );
}

function ImportPropertiesModal({ object, objects, onClose, onSaved }: { object: string; objects: any[]; onClose: () => void; onSaved: () => void }) {
  const t = useT('panels');
  const [target, setTarget] = useState(object);
  const [mode, setMode] = useState<'skip' | 'upsert'>('skip');
  const [text, setText] = useState('');
  const [fileBase64, setFileBase64] = useState('');
  const [fileName, setFileName] = useState('');
  const [res, setRes] = useState<any>(null);

  const onFile = async (f?: File) => {
    if (!f) {
      setFileBase64('');
      setText('');
      setFileName('');
      return;
    }
    setFileName(f.name);
    if (f.name.toLowerCase().endsWith('.xlsx')) {
      const dataUrl = await new Promise<string>((resolve) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result ?? ''));
        fr.readAsDataURL(f);
      });
      setFileBase64(dataUrl);
      setText('');
    } else if (f.name.toLowerCase().endsWith('.csv')) {
      setFileBase64('');
      setText(await readCsvFile(f));
    } else {
      setFileBase64('');
      setText(await f.text());
    }
  };

  const runImport = async () => {
    const payload = fileBase64
      ? { object: target, format: 'xlsx', fileBase64, mode }
      : { object: target, format: fileName.toLowerCase().endsWith('.csv') ? 'csv' : 'auto', content: text, mode };
    const out = await act(() => api.post('/api/properties/import', payload), t('Import abgeschlossen'));
    if (out) setRes(out);
  };

  return (
    <Modal
      title={t('Eigenschaften importieren')}
      onClose={res ? onSaved : onClose}
      footer={
        res ? (
          <button className="btn" onClick={onSaved}>
            {t('Fertig')}
          </button>
        ) : (
          <button className="btn" disabled={!fileBase64 && !text.trim()} onClick={runImport}>
            <Icon name="upload" />{' '}{t('Importieren')}
          </button>
        )
      }
    >
      {res ? (
        <>
          <p>
            <strong>{t('{groups} Gruppen und {props} Eigenschaften angelegt', { groups: res.created_groups, props: res.created_properties })}</strong>
          </p>
          {(res.updated_groups > 0 || res.updated_properties > 0) && (
            <p className="small">{t('{groups} Gruppen und {props} Eigenschaften aktualisiert', { groups: res.updated_groups, props: res.updated_properties })}</p>
          )}
          <p className="muted small">
            {t('{existing} bereits vorhanden · {standard} Standardfelder · {dividers} Trennzeilen übersprungen', {
              existing: res.skipped_existing ?? 0,
              standard: res.skipped_standard ?? 0,
              dividers: res.skipped_dividers ?? 0,
            })}
          </p>
          {res.errors?.length > 0 && (
            <div className="card" style={{ padding: 10, maxHeight: 160, overflow: 'auto' }}>
              {res.errors.slice(0, 30).map((e: any, i: number) => (
                <div key={i} className="small">
                  [{e.object}] {e.label}: {e.error}
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {t('Unterstützt HyperLevel-JSON, Tabellen-CSV und Excel (.xlsx) mit Spaltenüberschriften als Gruppen. Mehrblättrige Dateien (Contacts / Opportunities) ordnen automatisch zu.')}
          </p>
          <div className="grid2">
            <Field label={t('Ziel-Objekt')}>
              <Select value={target} onChange={setTarget} options={objects.map((o) => [o.key, o.plural] as [string, string])} />
            </Field>
            <Field label={t('Bei Duplikaten')}>
              <Select value={mode} onChange={(v) => setMode(v === 'upsert' ? 'upsert' : 'skip')} options={[['skip', t('Vorhandene überspringen')], ['upsert', t('Vorhandene aktualisieren')]]} />
            </Field>
          </div>
          <Field label={t('Datei (.json, .csv, .xlsx)')}>
            <input type="file" accept=".json,.csv,.xlsx,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => void onFile(e.target.files?.[0])} />
            {fileBase64 && <div className="muted small" style={{ marginTop: 4 }}>{fileName}</div>}
          </Field>
          {!fileBase64 && (
            <Field label={t('Oder JSON / CSV einfügen')}>
              <Textarea value={text} onChange={setText} rows={5} placeholder={'{"groups":[],"properties":[]}'} />
            </Field>
          )}
        </>
      )}
    </Modal>
  );
}

function AssocLabels({ object, objects }: { object: string; objects: any[] }) {
  const t = useT('panels');
  const types = useAssocTypes();
  const all = useLoad(() => api.get<any[]>('/api/association-labels'), [object]);
  const mine = (all.data ?? []).filter((l) => l.a_type === object || l.b_type === object);
  const [other, setOther] = useState('');
  const [name, setName] = useState('');
  const label = (t: string) => types.find((x) => x.type === t)?.label ?? objects.find((o) => o.key === t)?.label ?? t;
  return (
    <div className="card" data-tour="props-labels">
      <h2>
        <Icon name="link" />{' '}{t('Verknüpfungs-Labels')}
      </h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t('Beschreiben, wie Datensätze zusammenhängen – z. B. Kontakt ↔ Firma: „Entscheider“, „Rechnungsempfänger“.')}
      </p>
      {mine.map((l) => {
        const o = l.a_type === object ? l.b_type : l.a_type;
        return (
          <div key={l.id} className="assoc-row">
            <div className="grow">
              <Badge tone="purple">{l.name}</Badge> <span className="muted small">{t('mit')} {label(o)}</span>
            </div>
            <button className="icon-btn" aria-label={t('Label {name} löschen', { name: l.name })} onClick={() => confirmAsk(t('Label „{name}“ löschen? Es verschwindet von allen Verknüpfungen.', { name: l.name })) && act(() => api.del(`/api/association-labels/${l.id}`)).then(all.reload)}>
              ✕
            </button>
          </div>
        );
      })}
      {!mine.length && <p className="muted small">{t('Noch keine Labels.')}</p>}
      <div className="row" style={{ marginTop: 8 }}>
        <div style={{ width: 130 }}>
          <Select value={other} onChange={setOther} placeholder="mit…" options={types.filter((t) => t.type !== 'task').map((t) => [t.type, t.label] as [string, string])} />
        </div>
        <div className="grow">
          <Input value={name} onChange={setName} placeholder={t('Label, z. B. Entscheider')} />
        </div>
        <button className="btn" disabled={!other || !name.trim()} aria-label={t('Label anlegen')} onClick={() => act(() => api.post('/api/association-labels', { a_type: object, b_type: other, name }), t('Label angelegt')).then((r) => r && (setName(''), all.reload()))}>
          +
        </button>
      </div>
    </div>
  );
}

export function Properties({ object: initial }: { object?: string }) {
  const t = useT('panels');
  const meta = useLoad(() => api.get<any>('/api/properties'), []);
  const [object, setObject] = useState(initial || 'contact');
  const [q, setQ] = useState('');
  const [modal, setModal] = useState<any>(null);
  const [showStd, setShowStd] = useState(false);
  if (!meta.data) return <Spinner />;
  const objects: any[] = meta.data.objects;
  const obj = objects.find((o) => o.key === object) ?? objects[0];
  const props = meta.data.properties.filter((p: any) => p.object_key === obj.key && (!q || `${p.label} ${p.key}`.toLowerCase().includes(q.toLowerCase())));
  const groups = meta.data.groups.filter((g: any) => g.object_key === obj.key);
  const standard: any[] = meta.data.standard[obj.key] ?? [];
  const reload = () => (meta.reload(), refreshAssocTypes());
  const sections: [any | null, any[]][] = [[null, props.filter((p: any) => !p.group_key || !groups.some((g: any) => g.key === p.group_key))], ...groups.map((g: any) => [g, props.filter((p: any) => p.group_key === g.key)] as [any, any[]])];
  const contact = obj.key === 'contact';
  return (
    <>
      <PageHead title={t('Eigenschaften')} sub={t('Eigene Felder für Kontakte, Firmen, Deals und eigene Objekte – mit Gruppen und Verknüpfungs-Labels')}>
        <button className="btn secondary" data-tour="props-import" onClick={() => setModal({ kind: 'import' })}>
          <Icon name="upload" />{' '}{t('Import')}
        </button>
        <button className="btn secondary" data-tour="props-export" onClick={() => setModal({ kind: 'export' })}>
          <Icon name="download" />{' '}{t('Export')}
        </button>
        <Link to="objects" className="btn secondary">
          <Icon name="objects" />{' '}{t('Objekte')}
        </Link>
      </PageHead>
      <Tabs tabs={objects.map((o) => [o.key, o.plural] as [string, string])} value={obj.key} onChange={(k) => (setObject(k), navigate(`properties/${k}`))} />
      <div className="row props-layout">
        <div className="grow" style={{ flex: '3 1 520px' }}>
          <div className="row list-tools" data-tour="props-tools">
            <div className="grow">
              <Input value={q} onChange={setQ} placeholder={t('Eigenschaft suchen…')} />
            </div>
            <button className="btn secondary" data-tour="props-new-group" onClick={() => setModal({ kind: 'group' })}>
              {t('+ Gruppe')}
            </button>
            <button className="btn" data-tour="props-new" onClick={() => setModal({ kind: 'prop' })}>
              {t('+ Eigenschaft')}
            </button>
          </div>
          <div className="table-wrap" data-tour="props-table">
            <table className="t props-table">
              <thead>
                <tr>
                  <th>{t('Bezeichnung')}</th>
                  <th>{t('Interner Name')}</th>
                  <th>{t('Typ')}</th>
                  <th></th>
                  <th style={{ width: 80 }}></th>
                </tr>
              </thead>
              <tbody>
                {sections.map(([g, list]) =>
                  g || list.length ? (
                    <PropSection key={g?.id ?? '_'} group={g} list={list} contact={contact} onEdit={(p) => setModal({ kind: 'prop', prop: p })} onEditGroup={(gr) => setModal({ kind: 'group', group: gr })} reload={reload} />
                  ) : null,
                )}
                {!props.length && !groups.length && (
                  <tr>
                    <td colSpan={5}>
                      <Empty>{t('Noch keine eigenen Eigenschaften für')}{' '}{obj.plural}.</Empty>
                    </td>
                  </tr>
                )}
                <tr className="group-row">
                  <td colSpan={5}>
                    <button className="th-sort" onClick={() => setShowStd(!showStd)} aria-expanded={showStd}>
                      {showStd ? '▾' : '▸'}{' '}{t('Standard-Eigenschaften (')}{standard.length})
                    </button>
                  </td>
                </tr>
                {showStd &&
                  standard.map((s) => (
                    <tr key={s.key} className="std-row">
                      <td>{s.label}</td>
                      <td className="mono muted">{s.key}</td>
                      <td>{TYPE_LABELS[s.type] ?? s.type}</td>
                      <td>
                        <Badge>Standard</Badge>
                      </td>
                      <td></td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
        <div style={{ flex: '1 1 300px', minWidth: 0 }}>
          <div className="card obj-info" data-tour="props-object">
            <h2>
              <Icon name={objIcon(obj.icon)} /> {obj.plural}
            </h2>
            <p className="muted small" style={{ marginTop: 0 }}>
              {obj.builtin ? t('Standard-Objekt') : `Eigenes Objekt · interner Name ${obj.key}`}
              <br />
              {props.length}{' '}{t('eigene Eigenschaften ·')}{' '}{groups.length}{' '}{t('Gruppen')}
            </p>
            {obj.key === 'contact' && <p className="small">{t('Werte stehen auf der Kontaktseite und in Platzhaltern')}{' '}{'{{contact.custom.…}}'}.</p>}
            {obj.key === 'opportunity' && <p className="small">{t('Werte bearbeitest du im Deal-Dialog der Pipeline.')}</p>}
            {!obj.builtin && <Link to={`objects/${obj.key}`}>{t('Zu den')}{' '}{obj.plural} →</Link>}
            {obj.key === 'company' && <Link to="companies">{t('Zu den Firmen →')}</Link>}
          </div>
          <AssocLabels object={obj.key} objects={objects} />
        </div>
      </div>
      {modal?.kind === 'prop' && <PropertyModal object={obj.key} prop={modal.prop} groups={groups} contact={contact} onClose={() => setModal(null)} onSaved={() => (setModal(null), reload())} />}
      {modal?.kind === 'group' && <GroupModal object={obj.key} group={modal.group} onClose={() => setModal(null)} onSaved={() => (setModal(null), reload())} />}
      {modal?.kind === 'export' && <ExportPropertiesModal object={obj.key} objects={objects} onClose={() => setModal(null)} />}
      {modal?.kind === 'import' && <ImportPropertiesModal object={obj.key} objects={objects} onClose={() => setModal(null)} onSaved={() => (setModal(null), reload())} />}
    </>
  );
}

function PropSection({ group, list, contact, onEdit, onEditGroup, reload }: { group: any | null; list: any[]; contact: boolean; onEdit: (p: any) => void; onEditGroup: (g: any) => void; reload: () => void }) {
  const t = useT('panels');
  return (
    <>
      {group && (
        <tr className="group-row">
          <td colSpan={4}>
            <strong>{group.label}</strong> <span className="muted small">({list.length})</span>
          </td>
          <td className="actions-cell">
            <button className="icon-btn" aria-label={t('Gruppe {name} umbenennen', { name: group.label })} onClick={() => onEditGroup(group)}>
              <Icon name="edit" size={14} />
            </button>
            <button className="icon-btn" aria-label={t('Gruppe {name} löschen', { name: group.label })} onClick={() => confirmAsk(t('Gruppe „{name}“ löschen? Die Eigenschaften bleiben (ohne Gruppe).', { name: group.label })) && act(() => api.del(`/api/property-groups/${group.id}`)).then(reload)}>
              ✕
            </button>
          </td>
        </tr>
      )}
      {list.map((p) => (
        <tr key={p.id} className="click" {...pressable(() => onEdit(p))}>
          <td>
            <strong>{p.label}</strong>
            {p.description && <div className="muted small">{p.description}</div>}
          </td>
          <td className="mono muted">{p.key}</td>
          <td>
            {TYPE_LABELS[p.type] ?? p.type}
            {p.options?.length ? <span className="muted small"> · {p.options.length}{' '}{t('Optionen')}</span> : null}
          </td>
          <td>
            {p.required && <Badge tone="yellow">{t('Pflicht')}</Badge>} {p.unique && <Badge tone="purple">{t('eindeutig')}</Badge>}
          </td>
          <td className="actions-cell" onClick={(e) => e.stopPropagation()}>
            <button className="icon-btn" aria-label={t('{name} bearbeiten', { name: p.label })} onClick={() => onEdit(p)}>
              <Icon name="edit" size={14} />
            </button>
            <button
              className="icon-btn"
              aria-label={t('{name} löschen', { name: p.label })}
              onClick={() => confirmAsk(contact ? t('„{name}“ löschen? Die Werte bleiben am Kontakt gespeichert.', { name: p.label }) : t('„{name}“ löschen? Die gespeicherten Werte werden entfernt.', { name: p.label })) && act(() => api.del(`/api/properties/${p.id}`)).then(reload)}
            >
              ✕
            </button>
          </td>
        </tr>
      ))}
    </>
  );
}
