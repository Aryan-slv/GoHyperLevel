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
    <Modal title={prop ? t('Eigenschaft „{name}“', { name: prop.label }) : t('Neue Eigenschaft')} onClose={onClose} footer={<button className="btn" disabled={!p.label.trim()} onClick={save}>{t('Speichern')}</button>}>
      <div className="grid2">
        <Field label={t('Bezeichnung *')} tour="prop-label">
          <Input value={p.label} onChange={(v) => setP({ ...p, label: v })} autoFocus placeholder={t('z. B. Vertragsende')} />
        </Field>
        <Field label={t('Interner Name')} hint={prop ? t('Lässt sich nicht mehr ändern') : t('Leer = aus der Bezeichnung')}>
          <Input value={p.key} onChange={(v) => setP({ ...p, key: v })} disabled={!!prop} placeholder="vertragsende" className="mono" />
        </Field>
        <Field label={t('Typ')} tour="prop-type">
          <Select value={p.type} onChange={(v) => setP({ ...p, type: v })} options={types.map((tp) => [tp, t(TYPE_LABELS[tp])] as [string, string])} />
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
      <div className="row">
        <Check checked={p.required} onChange={(v) => setP({ ...p, required: v })} label={t('Pflichtfeld')} />
        {!['checkbox', 'multiselect', 'textarea', 'file'].includes(p.type) && <Check checked={p.unique} onChange={(v) => setP({ ...p, unique: v })} label={t('Eindeutig (keine zwei Datensätze mit gleichem Wert)')} />}
      </div>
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
          <Select value={other} onChange={setOther} placeholder={t('mit…')} options={types.filter((tp) => tp.type !== 'task').map((tp) => [tp.type, t(tp.label)] as [string, string])} />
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
  const [groupFilter, setGroupFilter] = useState('');
  const [view, setView] = useState<'list' | 'grid'>(() => (localStorage.getItem('pghl.props.view') === 'grid' ? 'grid' : 'list'));
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [modal, setModal] = useState<any>(null);
  const [showStd, setShowStd] = useState(false);
  // Select mode: ids of the ticked fields and folders.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pickedGroups, setPickedGroups] = useState<Set<string>>(new Set());
  if (!meta.data) return <Spinner />;
  const objects: any[] = meta.data.objects;
  const obj = objects.find((o) => o.key === object) ?? objects[0];
  const groups = meta.data.groups.filter((g: any) => g.object_key === obj.key);
  const allObjProps = meta.data.properties.filter((p: any) => p.object_key === obj.key);
  const query = q.trim().toLowerCase();
  const matchesQ = (p: { label: string; key: string; description?: string }) => !query || `${p.label} ${p.key} ${p.description ?? ''}`.toLowerCase().includes(query);
  const groupKeys = new Set(groups.map((g: any) => g.key));
  const isLoose = (p: any) => !p.group_key || !groupKeys.has(p.group_key);

  const countByGroup = new Map<string, number>();
  let looseTotal = 0;
  for (const p of allObjProps) {
    if (isLoose(p)) looseTotal++;
    else countByGroup.set(p.group_key, (countByGroup.get(p.group_key) ?? 0) + 1);
  }

  const allStandard: any[] = meta.data.standard[obj.key] ?? [];
  const standard = allStandard.filter(matchesQ);
  const reload = () => (meta.reload(), refreshAssocTypes());
  const contact = obj.key === 'contact';
  const defaultOpen = allObjProps.length <= 25;

  const setViewMode = (next: 'list' | 'grid') => {
    setView(next);
    try {
      localStorage.setItem('pghl.props.view', next);
    } catch {
      /* private mode */
    }
  };

  const folderId = (gKey: string) => `${obj.key}:${gKey}`;
  const isFolderOpen = (gKey: string) => {
    if (query || groupFilter) return true;
    const saved = openMap[folderId(gKey)];
    return saved !== undefined ? saved : defaultOpen;
  };
  const toggleFolder = (gKey: string) => setOpenMap((prev) => ({ ...prev, [folderId(gKey)]: !isFolderOpen(gKey) }));

  type Section = { key: string; group: any | null; list: any[]; total: number };
  const allSections: Section[] = [
    ...(looseTotal > 0 ? [{ key: '__none__', group: null, list: allObjProps.filter((p: any) => isLoose(p) && matchesQ(p)), total: looseTotal }] : []),
    ...groups.map((g: any) => ({
      key: g.key,
      group: g,
      list: allObjProps.filter((p: any) => p.group_key === g.key && matchesQ(p)),
      total: countByGroup.get(g.key) ?? 0,
    })),
  ];

  const sections = allSections.filter((s) => {
    if (groupFilter && s.key !== groupFilter) return false;
    if (query && s.list.length === 0) return false;
    return true;
  });

  const anyOpen = sections.some((s) => isFolderOpen(s.key));
  const toggleAllFolders = () => {
    const next = !anyOpen;
    const patch: Record<string, boolean> = {};
    for (const s of sections) patch[folderId(s.key)] = next;
    setOpenMap((prev) => ({ ...prev, ...patch }));
  };

  const showStdFolder = !groupFilter && (!query || standard.length > 0);

  const clearPicks = () => (setPicked(new Set()), setPickedGroups(new Set()));
  const chosen: any[] = allObjProps.filter((p: any) => picked.has(p.id));
  const chosenGroups: any[] = groups.filter((g: any) => pickedGroups.has(g.id));
  const filtered = !!query || !!groupFilter;
  const toggled = (set: Set<string>, ids: string[], on: boolean) => {
    const next = new Set(set);
    for (const i of ids) on ? next.add(i) : next.delete(i);
    return next;
  };
  /** Ticks what is on screen; a folder itself only while no search or filter hides part of it. */
  const pickSections = (list: Section[], on: boolean) => {
    setPicked((s) => toggled(s, list.flatMap((x) => x.list.map((p: any) => p.id)), on));
    if (!filtered || !on) setPickedGroups((s) => toggled(s, list.flatMap((x) => (x.group ? [x.group.id] : [])), on));
  };
  const pickField = (p: any, on: boolean) => {
    setPicked((s) => toggled(s, [p.id], on));
    // A folder is no longer wholly selected once one of its fields is unticked.
    const g = groups.find((x: any) => x.key === p.group_key);
    if (!on && g) setPickedGroups((s) => toggled(s, [g.id], false));
  };
  const shown = sections.flatMap((s) => s.list);
  const allShown = shown.length > 0 && shown.every((p: any) => picked.has(p.id));

  const deleteFields = async () => {
    const n = chosen.length;
    const names = chosen.slice(0, 5).map((p) => p.label).join(', ') + (n > 5 ? ', …' : '');
    const what = contact ? t('Die Werte bleiben an den Kontakten gespeichert.') : t('Die gespeicherten Werte werden endgültig entfernt.');
    if (!confirmAsk(`${t('{n} Eigenschaften löschen?', { n })}\n${names}\n\n${what}`)) return;
    if (n > 20 && window.prompt(t('Zum Bestätigen die Zahl {n} eintippen.', { n }))?.trim() !== String(n)) return;
    if (await act(() => api.post('/api/properties/bulk-delete', { ids: chosen.map((p) => p.id) }), t('Gelöscht'))) (setPicked(new Set()), reload());
  };
  const deleteGroups = async () => {
    const n = chosenGroups.length;
    if (!confirmAsk(`${t('{n} Gruppen löschen? Die Eigenschaften bleiben (ohne Gruppe).', { n })}\n${chosenGroups.map((g) => g.label).join(', ')}`)) return;
    if (await act(() => api.post('/api/properties/bulk-delete', { group_ids: chosenGroups.map((g) => g.id) }), t('Gelöscht'))) (setPickedGroups(new Set()), setGroupFilter(''), reload());
  };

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
      <Tabs tabs={objects.map((o) => [o.key, t(o.plural)] as [string, string])} value={obj.key} onChange={(k) => (setObject(k), setGroupFilter(''), clearPicks(), navigate(`properties/${k}`))} />
      <div className="row props-layout">
        <div className="grow" style={{ flex: '3 1 520px', minWidth: 0 }}>
          <div className="row list-tools props-tools" data-tour="props-tools">
            <div className="grow" style={{ minWidth: 180 }}>
              <Input value={q} onChange={setQ} placeholder={t('Eigenschaft suchen…')} />
            </div>
            {(groups.length > 0 || looseTotal > 0) && (
              <div className="props-group-filter">
                <Select
                  value={groupFilter}
                  onChange={setGroupFilter}
                  options={[
                    ['', t('Alle Gruppen')],
                    ...groups.map((g: any) => [g.key, `${g.label} (${countByGroup.get(g.key) ?? 0})`] as [string, string]),
                    ...(looseTotal > 0 ? [['__none__', `${t('Ohne Gruppe')} (${looseTotal})`] as [string, string]] : []),
                  ]}
                />
              </div>
            )}
            <div className="seg" role="group" aria-label={t('Darstellung')}>
              <button type="button" className={view === 'list' ? 'on' : ''} onClick={() => setViewMode('list')}>
                <Icon name="list" size={14} /> {t('Liste')}
              </button>
              <button type="button" className={view === 'grid' ? 'on' : ''} onClick={() => setViewMode('grid')}>
                <Icon name="grid" size={14} /> {t('Raster')}
              </button>
            </div>
            {sections.length > 0 && !query && !groupFilter && (
              <button type="button" className="btn secondary" onClick={toggleAllFolders}>
                {anyOpen ? t('Alle zuklappen') : t('Alle aufklappen')}
              </button>
            )}
            {(groups.length > 0 || allObjProps.length > 0) && (
              <button type="button" className="btn secondary" aria-pressed={selecting} onClick={() => (setSelecting(!selecting), clearPicks())}>
                {selecting ? t('Auswahl beenden') : t('Auswählen')}
              </button>
            )}
            <button className="btn secondary" data-tour="props-new-group" onClick={() => setModal({ kind: 'group' })}>
              {t('+ Gruppe')}
            </button>
            <button className="btn" data-tour="props-new" onClick={() => setModal({ kind: 'prop' })}>
              {t('+ Eigenschaft')}
            </button>
          </div>

          {selecting && (
            <div className="row list-tools" style={{ alignItems: 'center', gap: 12 }}>
              <Check checked={allShown} onChange={(on) => pickSections(sections, on)} label={t('Alle angezeigten auswählen ({n})', { n: shown.length })} />
              <span className="muted small grow" role="status">
                {t('{fields} Eigenschaften, {groups} Gruppen gewählt', { fields: chosen.length, groups: chosenGroups.length })}
              </span>
              <button type="button" className="btn small danger" disabled={!chosen.length} onClick={deleteFields}>
                {t('Eigenschaften löschen ({n})', { n: chosen.length })}
              </button>
              <button type="button" className="btn small secondary" disabled={!chosenGroups.length} onClick={deleteGroups}>
                {t('Nur Gruppen löschen ({n})', { n: chosenGroups.length })}
              </button>
            </div>
          )}

          <div className={`props-folders${view === 'grid' ? ' grid' : ''}`} data-tour="props-table">
            {sections.map((s) => (
              <PropFolder
                key={s.group?.id ?? s.key}
                group={s.group}
                list={s.list}
                total={s.total}
                filtered={!!query}
                selecting={selecting}
                picked={picked}
                groupPicked={!!s.group && pickedGroups.has(s.group.id)}
                onPickFolder={(on) => pickSections([s], on)}
                onPickField={pickField}
                open={isFolderOpen(s.key)}
                onToggle={() => toggleFolder(s.key)}
                view={view}
                contact={contact}
                onEdit={(p) => setModal({ kind: 'prop', prop: p })}
                onEditGroup={(gr) => setModal({ kind: 'group', group: gr })}
                reload={reload}
              />
            ))}

            {!allObjProps.length && !groups.length && (
              <div className="card" style={{ gridColumn: '1 / -1' }}>
                <Empty>{t('Noch keine eigenen Eigenschaften für')}{' '}{obj.plural}.</Empty>
              </div>
            )}

            {(query || groupFilter) && !sections.length && allObjProps.length > 0 && !showStdFolder && (
              <div className="card" style={{ gridColumn: '1 / -1' }}>
                <Empty>{t('Keine passenden Eigenschaften gefunden.')}</Empty>
              </div>
            )}

            {showStdFolder && (
              <div className={`props-folder std${showStd || query ? ' open' : ''}`}>
                <div className="props-folder-head">
                  <button type="button" className="props-folder-toggle" aria-expanded={showStd || !!query} onClick={() => setShowStd(!showStd)}>
                    <Icon name={showStd || query ? 'chevronDown' : 'chevronRight'} size={16} />
                    <span className="props-folder-icon">
                      <Icon name={showStd || query ? 'folderOpen' : 'folder'} size={16} />
                    </span>
                    <span className="props-folder-title">{t('Standard-Eigenschaften')}</span>
                    <span className="props-folder-count">{standard.length}</span>
                  </button>
                </div>
                {(showStd || !!query) && (
                  <div className="props-folder-body">
                    {view === 'list' ? (
                      <div className="table-wrap">
                        <table className="t props-table">
                          <thead>
                            <tr>
                              <th>{t('Bezeichnung')}</th>
                              <th>{t('Interner Name')}</th>
                              <th>{t('Typ')}</th>
                              <th></th>
                            </tr>
                          </thead>
                          <tbody>
                            {standard.map((s) => (
                              <tr key={s.key} className="std-row">
                                <td>{t(s.label)}</td>
                                <td className="mono muted">{s.key}</td>
                                <td>{t(TYPE_LABELS[s.type] ?? s.type)}</td>
                                <td>
                                  <Badge>Standard</Badge>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="props-field-grid">
                        {standard.map((s) => (
                          <div key={s.key} className="props-field-card std">
                            <div className="props-field-label">{t(s.label)}</div>
                            <div className="mono muted props-field-key">{s.key}</div>
                            <div className="props-field-meta">
                              <Badge>{t(TYPE_LABELS[s.type] ?? s.type)}</Badge>
                              <Badge>Standard</Badge>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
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
              {allObjProps.length}{' '}{t('eigene Eigenschaften ·')}{' '}{groups.length}{' '}{t('Gruppen')}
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

function PropFolder({
  group,
  list,
  total,
  filtered,
  selecting,
  picked,
  groupPicked,
  onPickFolder,
  onPickField,
  open,
  onToggle,
  view,
  contact,
  onEdit,
  onEditGroup,
  reload,
}: {
  group: any | null;
  list: any[];
  total: number;
  filtered: boolean;
  selecting: boolean;
  picked: Set<string>;
  groupPicked: boolean;
  onPickFolder: (on: boolean) => void;
  onPickField: (p: any, on: boolean) => void;
  open: boolean;
  onToggle: () => void;
  view: 'list' | 'grid';
  contact: boolean;
  onEdit: (p: any) => void;
  onEditGroup: (g: any) => void;
  reload: () => void;
}) {
  const t = useT('panels');
  const title = group ? group.label : t('Ohne Gruppe');
  const countLabel = filtered && list.length !== total ? `${list.length} / ${total}` : String(list.length);
  const folderPicked = list.length ? list.every((p) => picked.has(p.id)) && (!group || filtered || groupPicked) : groupPicked;
  const press = (p: any) => (selecting ? onPickField(p, !picked.has(p.id)) : onEdit(p));
  const box = (p: any) => (
    <input type="checkbox" checked={picked.has(p.id)} aria-label={t('{name} auswählen', { name: p.label })} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => onPickField(p, e.target.checked)} />
  );
  return (
    <div className={`props-folder${open ? ' open' : ''}`}>
      <div className="props-folder-head">
        {selecting && (group || list.length > 0) && (
          <input type="checkbox" style={{ marginLeft: 12 }} checked={folderPicked} aria-label={t('{name} auswählen', { name: title })} onChange={(e) => onPickFolder(e.target.checked)} />
        )}
        <button type="button" className="props-folder-toggle" aria-expanded={open} onClick={onToggle}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
          <span className="props-folder-icon">
            <Icon name={open ? 'folderOpen' : 'folder'} size={16} />
          </span>
          <span className="props-folder-title">{title}</span>
          <span className="props-folder-count">{countLabel}</span>
        </button>
        {group && (
          <div className="props-folder-actions" onClick={(e) => e.stopPropagation()}>
            <button className="icon-btn" aria-label={t('Gruppe {name} umbenennen', { name: group.label })} onClick={() => onEditGroup(group)}>
              <Icon name="edit" size={14} />
            </button>
            <button className="icon-btn" aria-label={t('Gruppe {name} löschen', { name: group.label })} onClick={() => confirmAsk(t('Gruppe „{name}“ löschen? Die Eigenschaften bleiben (ohne Gruppe).', { name: group.label })) && act(() => api.del(`/api/property-groups/${group.id}`)).then(reload)}>
              ✕
            </button>
          </div>
        )}
      </div>
      {open && (
        <div className="props-folder-body">
          {!list.length ? (
            <div style={{ padding: 14 }}>
              <Empty>{t('Keine Eigenschaften in dieser Gruppe.')}</Empty>
            </div>
          ) : view === 'list' ? (
            <div className="table-wrap">
              <table className="t props-table">
                <thead>
                  <tr>
                    {selecting && <th style={{ width: 32 }}></th>}
                    <th>{t('Bezeichnung')}</th>
                    <th>{t('Interner Name')}</th>
                    <th>{t('Typ')}</th>
                    <th></th>
                    <th style={{ width: 80 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.id} className="click" {...pressable(() => press(p))}>
                      {selecting && <td>{box(p)}</td>}
                      <td>
                        <strong>{p.label}</strong>
                        {p.description && <div className="muted small">{p.description}</div>}
                      </td>
                      <td className="mono muted">{p.key}</td>
                      <td>
                        {t(TYPE_LABELS[p.type] ?? p.type)}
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
                </tbody>
              </table>
            </div>
          ) : (
            <div className="props-field-grid">
              {list.map((p) => (
                <div key={p.id} className="props-field-card" {...pressable(() => press(p))}>
                  <div className="props-field-top">
                    {selecting && box(p)}
                    <div className="props-field-label">{p.label}</div>
                    <div className="props-folder-actions" onClick={(e) => e.stopPropagation()}>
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
                    </div>
                  </div>
                  <div className="mono muted props-field-key">{p.key}</div>
                  {p.description && <div className="muted small">{p.description}</div>}
                  <div className="props-field-meta">
                    <Badge>
                      {t(TYPE_LABELS[p.type] ?? p.type)}
                      {p.options?.length ? ` · ${p.options.length}` : ''}
                    </Badge>
                    {p.required && <Badge tone="yellow">{t('Pflicht')}</Badge>}
                    {p.unique && <Badge tone="purple">{t('eindeutig')}</Badge>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
