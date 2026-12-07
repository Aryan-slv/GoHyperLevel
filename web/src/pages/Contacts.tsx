import { cached } from '../api-cache';
import { BATCH, BatchProgress, useBatches } from '../bulk';
import { useSession } from '../session';
import { useEffect, useState, type ReactNode } from 'react';
import { Bell, Briefcase, Calendar, CheckSquare, DollarSign, FileText, ArrowLeft, History, Network, StickyNote, Trash2, X } from 'lucide-react';
import { Icon, channelIcon } from '../icons';
import { api, d, dt, msgStatus, name } from '../api';
import { ElsewhereHint } from './AgencyLists';
import { AiComposerAddon } from './AiAssistant';
import { MessageMedia, useMetaComposer, type ExtraChannel } from './MetaInbox';
import { CallButton, CallInfo } from './Calls';
import { ContactCourses } from './Courses';
import { AttributionFilter, ContactAttribution, attrQs, pickAttr, type AttrFilter } from './Attribution';
import { CanvasPin } from '../canvas/pin';
import { act, Badge, Check, confirmAsk, Empty, Field, Input, Link, Modal, navigate, PageHead, pressable, Select, Spinner, Tabs, Textarea, toast, useLoad, useRoute } from '../ui';
import { messageText } from './EmailBuilder';
import { useIntent } from '../onboarding/plan';
import { MailEngagement } from './MailEngagement';
import { PluginPanels } from '../werkstatt/PluginFrame';
import { ContactDeals } from './DealContacts';
import { RecordImport } from './RecordImport';
import { AssociationsPanel, CompanyFilter, FieldFolders, companyQs, pickCompany, type CompanyFilterValue } from './ObjectKit';
import { ContactLeadScore, LeadScoreFilter, ScoreBadge, pickScore, scoreQs, useLeadScores, type ScoreFilterValue } from './LeadScoring';
import { ContactService, HealthBadge, HealthFilter, useHealthScores } from './HealthScore';
import { ContactFollowUp, FollowUpFilter, followUpQs, type FollowUpView } from './ContactFollowUp';
import { useTags } from '../tags';
import { ContactTagInput, TagChips } from '../tag-chip';
import { NotesPanel } from './NotesPlus';
import { Later, PageSuspense, lazyPages, preload, whenIdle } from '../lazy';
import { IMPORT_CONSENT_DEFAULT, ImportConsentFields, type ImportConsent } from './ConsentKit';
import { useT } from '../i18n';
import { MoreFields, useSimpleColumns } from '../areas/fields';
import { CONTACT_COLUMNS, CONTACT_ESSENTIAL, CONTACT_MAIN_FIELDS } from '../areas/easy-core';
import '../areas/easy-core.css';
import { ContactBulkOwner } from './ContactBulkOwner';
import { ContactDnd, ContactOwner, ContactWorkflowRuns } from './ContactPanel';
import { ListPager, usePageSize } from './ListKit';
import { DraftNote, DraftOffer, finishDraft, useDraftFill, type ComposerDraft } from './MsgDrafts';
import { ColumnsButton, ExtraCells, ExtraHeads, SmartListBar, SortTh, useColumnFields, type ContactView, type SmartList } from './SmartLists';

const { ContactCalls } = lazyPages(() => import('./ContactCalls'), 'ContactCalls');
const { ContactConsent } = lazyPages(() => import('./ConsentContact'), 'ContactConsent');
const { ContactDupeBanner, ContactSequences } = lazyPages(() => import('./ContactSales'), 'ContactDupeBanner', 'ContactSequences');
const { ContactDocuments } = lazyPages(() => import('./ContactDocuments'), 'ContactDocuments');

/** [field, German label] – the labels are message ids of the contacts catalog (shown through t()). */
const FIELDS: [string, string][] = [
  ['first_name', 'Vorname'],
  ['last_name', 'Nachname'],
  ['email', 'E-Mail'],
  ['phone', 'Telefon'],
  ['company', 'Firma'],
  ['website', 'Webseite'],
  ['address', 'Adresse'],
  ['postal_code', 'PLZ'],
  ['city', 'Ort'],
  ['country', 'Land'],
  ['date_of_birth', 'Geburtstag'],
  ['source', 'Quelle'],
];

const APPT_STATUS: Record<string, string> = { confirmed: 'bestätigt', cancelled: 'abgesagt', showed: 'erschienen', noshow: 'nicht erschienen', blocked: 'blockiert' };

export { useTags };

function NewContact({ onClose, onSaved }: { onClose: () => void; onSaved: (c: any) => void }) {
  const t = useT('contacts');
  const [c, setC] = useState<any>({ tags: [] });
  const tags = useTags();
  const save = async () => {
    const r = await act(() => api.post('/api/contacts', c), t('Kontakt gespeichert'));
    if (r) onSaved(r);
  };
  return (
    <Modal title={t('Neuer Kontakt')} onClose={onClose} footer={<button className="btn" onClick={save}>{t('Speichern')}</button>}>
      <div className="grid2">
        {FIELDS.slice(0, 5).map(([k, l]) => (
          <Field key={k} label={t(l)} tour={`contact-${k}`}>
            <Input value={c[k]} onChange={(v) => setC({ ...c, [k]: v })} type={k === 'email' ? 'email' : 'text'} />
          </Field>
        ))}
      </div>
      {/* Einfach-Modus: website and tags behind "Weitere Felder" (inline in Profi) */}
      <MoreFields id="contact-new" values={[c.website, c.tags]} count={2}>
        <Field label={t('Webseite')} tour="contact-website">
          <Input value={c.website} onChange={(v) => setC({ ...c, website: v })} />
        </Field>
        <Field label={t('Tags')}>
          <ContactTagInput value={c.tags} onChange={(v) => setC({ ...c, tags: v })} suggestions={tags} />
        </Field>
      </MoreFields>
    </Modal>
  );
}

function ImportCsv({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useT('contacts');
  const [wf, setWf] = useState(false);
  const [cons, setCons] = useState<ImportConsent>(IMPORT_CONSENT_DEFAULT);
  return (
    <RecordImport
      object="contacts"
      title={t('Kontakte importieren (CSV)')}
      hint={t('Kopfzeile mit z. B. Vorname, Nachname, E-Mail, Telefon, Firma, Tags. GHL-Exporte werden erkannt. Doppelte E-Mails/Telefonnummern werden zusammengeführt.')}
      body={{ triggerWorkflows: wf, ...cons }}
      onClose={onClose}
      onDone={onDone}
      options={
        <>
          <Check checked={wf} onChange={setWf} label={t('Workflows auslösen (z. B. Willkommens-Mail)')} />
          <ImportConsentFields value={cons} onChange={setCons} />
        </>
      }
    />
  );
}

function BulkBar({ ids, onDone, workflows }: { ids: string[]; onDone: () => void; workflows: any[] }) {
  const t = useT('contacts');
  const [tag, setTag] = useState('');
  const [wf, setWf] = useState('');
  const batches = useBatches();
  const admin = useSession().user?.role === 'admin';
  const many = ids.length > BATCH;
  const count = (results: any[], key: string) => results.reduce((n, r) => n + (r?.[key] ?? 0), 0);
  // Beyond one batch the person confirms the number: automations that react to the change run for every contact.
  const sure = () => !many || confirmAsk(t('{n} Kontakte ändern? Automationen, die darauf reagieren, laufen für jeden davon.', { n: ids.length }));
  const bulk = async (action: string, extra: any = {}) => {
    const r = await batches.run(ids, (part) => api.post('/api/contacts/bulk', { ids: part, action, tag, ...extra }));
    if (r) {
      toast(t.plural(count(r, 'count'), { one: '{n} Kontakt aktualisiert', other: '{n} Kontakte aktualisiert' }));
      const kept = count(r, 'kept');
      if (kept) window.alert(t('Nicht gelöscht, weil noch Opportunities vorhanden sind: {n}', { n: kept }));
      onDone();
    }
  };
  const remove = () => {
    if (!many) return confirmAsk(t.plural(ids.length, { one: '{n} Kontakt löschen?', other: '{n} Kontakte löschen?' })) && void bulk('delete');
    const typed = window.prompt(t('Wirklich {n} Kontakte löschen? Zum Bestätigen die Zahl eintippen.', { n: ids.length }));
    if (typed?.replace(/\D/g, '') === String(ids.length)) void bulk('delete');
  };
  return (
    <div className="card row" style={{ marginBottom: 12, alignItems: 'center' }}>
      <strong>{t('{n} ausgewählt', { n: ids.length })}</strong>
      <div style={{ width: 160 }}>
        <Input value={tag} onChange={setTag} placeholder={t('Tag')} aria-label={t('Tag')} />
      </div>
      <button className="btn small secondary" disabled={!tag || !!batches.progress} onClick={() => sure() && bulk('add_tag')}>
        + {t('Tag')}
      </button>
      <button className="btn small secondary" disabled={!tag || !!batches.progress} onClick={() => sure() && bulk('remove_tag')}>
        − {t('Tag')}
      </button>
      {/* Einfach-Modus: workflow and "Nicht stören" behind one "Mehr" */}
      <span className="filter-fold">
        <MoreFields id="contacts-bulk" label={t('Mehr')}>
          <div style={{ width: 200 }}>
            <Select value={wf} onChange={setWf} placeholder={t('In Workflow aufnehmen…')} options={workflows.filter((w) => w.status === 'active').map((w) => [w.id, w.name])} />
          </div>
          <button
            className="btn small secondary"
            disabled={!wf || !!batches.progress}
            onClick={async () => {
              if (!sure()) return;
              const r = await batches.run(ids, (part) => api.post(`/api/workflows/${wf}/enroll`, { contact_ids: part }));
              if (r) toast(t('{n} aufgenommen', { n: count(r, 'enrolled') }));
            }}
          >
            {t('Starten')}
          </button>
          <ContactBulkOwner ids={ids} onDone={onDone} run={batches.run} confirm={sure} />
          <button className="btn small secondary" disabled={!!batches.progress} onClick={() => sure() && bulk('dnd', { value: true })}>
            {t('Nicht stören')}
          </button>
        </MoreFields>
      </span>
      {(!many || admin) && (
        <button className="btn small danger" disabled={!!batches.progress} onClick={remove}>
          {t('Löschen')}
        </button>
      )}
      <BatchProgress progress={batches.progress} onCancel={batches.cancel} />
    </div>
  );
}

export function Contacts() {
  const t = useT('contacts');
  // The contact that is open next to the list (iPad): its row is marked.
  const route = useRoute();
  const openId = route[0] === 'contacts' ? route[1] : undefined;
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [attr, setAttr] = useState<AttrFilter>({});
  const [company, setCompany] = useState<CompanyFilterValue>({});
  const [score, setScore] = useState<ScoreFilterValue>({});
  const [sort, setSort] = useState('');
  const [dir, setDir] = useState('');
  // Smart Lists 2.0 (pages/SmartLists.tsx): the open list and its columns (null = the page's own column choice).
  const [active, setActive] = useState('');
  const [cols, setCols] = useState<string[] | null>(null);
  const [health, setHealth] = useState('');
  // Contacts put aside until a date ("Wiedervorlage") are out of the list until then.
  const [followUp, setFollowUp] = useState<FollowUpView>('hide');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = usePageSize();
  // The parts of a contact's page come before the first click, not after it.
  useEffect(() => whenIdle(() => preload(ContactDupeBanner, ContactSequences), { delay: 1500 }), []);
  const [sel, setSel] = useState<string[]>([]);
  // `?import=1` (welcome wizard, "Erste Schritte"): the CSV import opens right away
  const importNow = useIntent('import');
  const [modal, setModal] = useState<'' | 'new' | 'import'>(importNow ? 'import' : '');
  const tags = useTags();
  const workflows = useLoad(() => cached<any[]>('/api/workflows'), []);
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(q), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const qs = `q=${encodeURIComponent(debounced)}${tag ? `&tag=${encodeURIComponent(tag)}` : ''}${attrQs(attr)}${companyQs(company)}${scoreQs(score)}${health ? `&health=${health}` : ''}${followUpQs(followUp, !!debounced)}${sort ? `&sort=${encodeURIComponent(sort)}${dir ? `&dir=${dir}` : ''}` : ''}`;
  // The contact page steps through the list as filtered and sorted here (ContactPager).
  useEffect(() => sessionStorage.setItem('pghl.contactsQs', qs), [qs]);
  const { data, loading, reload } = useLoad(() => api.get(`/api/contacts?${qs}&limit=${pageSize}&offset=${page * pageSize}`), [qs, page, pageSize]);
  const all = data?.contacts ?? [];
  // A selection belongs to the filter it was made with: never act on contacts the list no longer shows.
  useEffect(() => setSel([]), [qs]);
  const leadScores = useLeadScores(all.map((c: any) => c.id));
  const scores = useHealthScores(all.map((c: any) => c.id));
  // Einfach-Modus: name, e-mail, phone and tags; the rest via the "Spalten" picker (web/src/areas/easy-core.ts).
  const columns = useSimpleColumns(
    'contacts',
    CONTACT_COLUMNS.filter((k) => k !== 'score' || leadScores.enabled),
    CONTACT_ESSENTIAL,
    { name: t('Name'), email: t('E-Mail'), phone: t('Telefon'), tags: t('Tags'), score: t('Lead-Score'), source: t('Quelle'), health: t('Health'), created: t('Angelegt') },
  );
  const fields = useColumnFields(
    { name: t('Name'), email: t('E-Mail'), phone: t('Telefon'), tags: t('Tags'), score: t('Lead-Score'), source: t('Quelle'), health: t('Health'), created: t('Angelegt') },
    CONTACT_COLUMNS.filter((k) => k !== 'score' || leadScores.enabled),
  );
  const visible = cols ?? columns.visible;
  const col = (k: string) => visible.includes(k);
  const onSort = (s: string, way: string) => (setSort(s), setDir(way), setPage(0));
  const filter = { q, tags: tag ? [tag] : [], ...attr, ...company, ...score, ...(health ? { health } : {}) };
  const view: ContactView = { filter, columns: visible, sort, sort_dir: dir };
  const apply = (l: SmartList | null) => {
    const f = l?.filter ?? {};
    setActive(l?.id ?? '');
    setQ(f.q ?? '');
    setTag(f.tags?.[0] ?? '');
    setAttr(pickAttr(f));
    setCompany(pickCompany(f));
    setScore(pickScore(f));
    setHealth(f.health ?? '');
    setSort(l?.sort ?? '');
    setDir(l?.sort_dir ?? '');
    setCols(l ? l.columns : null);
    setPage(0);
  };
  // Filters beyond search and tag: one "Weitere Filter" in Einfach-Modus – open when one is set, its count shown when folded.
  const extraFilters = [attrQs(attr), companyQs(company), scoreQs(score), health, followUp === 'hide' ? '' : followUp].filter(Boolean).length;

  return (
    <>
      <PageHead title={t('Kontakte')} sub={data ? t.plural(data.total, { one: '{n} Kontakt', other: '{n} Kontakte' }) : undefined}>
        <button className="btn secondary" data-tour="contacts-import" onClick={() => setModal('import')}>
          {t('Import')}
        </button>
        <a className="btn secondary" data-tour="contacts-export" href={`/api/contacts/export.csv?${qs}&locationId=${encodeURIComponent(localStorage.getItem('pghl.location') ?? '')}`}>
          {t('Export')}
        </a>
        <button className="btn" data-tour="contacts-new" onClick={() => setModal('new')}>
          + {t('Kontakt')}
        </button>
      </PageHead>
      <SmartListBar active={active} base={{ filter: { q: '', tags: [] }, columns: columns.visible, sort: '', sort_dir: '' }} current={view} onApply={apply} />
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="grow" data-tour="contacts-search">
          <Input value={q} onChange={(v) => (setQ(v), setPage(0))} placeholder={t('Name, E-Mail, Telefon, Firma…')} aria-label={t('Kontakte durchsuchen')} />
        </div>
        <div style={{ width: 200 }} data-tour="contacts-tags">
          <Select value={tag} onChange={(v) => (setTag(v), setPage(0))} placeholder={t('Alle Tags')} aria={t('Nach Tag filtern')} options={tags} />
        </div>
        <span className="filter-fold">
          <MoreFields id="contacts-filters" label={t('Weitere Filter')} values={[extraFilters || '']} count={extraFilters}>
            <AttributionFilter value={attr} onChange={(v) => (setAttr(v), setPage(0))} />
            <CompanyFilter value={company} onChange={(v) => (setCompany(v), setPage(0))} />
            <LeadScoreFilter value={score} onChange={(v) => (setScore(v), setPage(0))} />
            <FollowUpFilter value={followUp} onChange={(v) => (setFollowUp(v), setPage(0))} />
            <HealthFilter value={health} onChange={(v) => (setHealth(v), setPage(0))} />
          </MoreFields>
        </span>
        {cols || !columns.picker ? <ColumnsButton fields={fields} value={visible} onChange={setCols} /> : columns.picker}
      </div>
      {sel.length > 0 && <BulkBar ids={sel} workflows={workflows.data ?? []} onDone={() => (setSel([]), reload())} />}
      {data && all.length > 0 && data.total > all.length && all.every((c: any) => sel.includes(c.id)) && (
        <p className="small" role="status">
          {sel.length >= data.total ? (
            <>
              {t('Alle {n} passenden Kontakte sind ausgewählt.', { n: data.total })}{' '}
              <button type="button" className="btn small ghost" onClick={() => setSel([])}>
                {t('Auswahl aufheben')}
              </button>
            </>
          ) : (
            <button type="button" className="btn small secondary" onClick={async () => setSel((await act(() => api.get<{ ids: string[] }>(`/api/contacts?${qs}&only=ids`)))?.ids ?? sel)}>
              {t('Alle {n} passenden Kontakte auswählen', { n: data.total })}
            </button>
          )}
        </p>
      )}
      {loading && !data ? (
        <Spinner />
      ) : all.length ? (
        <div className="table-wrap" data-tour="contacts-table">
          <table className="t">
            <thead>
              <tr>
                <th style={{ width: 30 }}>
                  <input type="checkbox" checked={all.every((c: any) => sel.includes(c.id))} onChange={(e) => setSel(e.target.checked ? all.map((c: any) => c.id) : [])} aria-label={t('Alle wählen')} />
                </th>
                <SortTh k="name" label={t('Name')} sort={sort} dir={dir} onSort={onSort} />
                {col('email') && <SortTh k="email" label={t('E-Mail')} sort={sort} dir={dir} onSort={onSort} />}
                {col('phone') && <SortTh k="phone" label={t('Telefon')} sort={sort} dir={dir} onSort={onSort} />}
                {col('tags') && <th>{t('Tags')}</th>}
                {col('score') && (
                  <th>
                    <button type="button" className={`th-sort${sort === 'score' ? ' on' : ''}`} onClick={() => onSort(sort === 'score' ? '' : 'score', '')}>
                      {t('Lead-Score')} {sort === 'score' ? '↓' : ''}
                    </button>
                  </th>
                )}
                {col('source') && <SortTh k="source" label={t('Quelle')} sort={sort} dir={dir} onSort={onSort} />}
                {col('health') && <th>{t('Health')}</th>}
                {col('created') && <SortTh k="created" label={t('Angelegt')} sort={sort} dir={dir} onSort={onSort} />}
                <ExtraHeads keys={visible} fields={fields} sort={sort} dir={dir} onSort={onSort} />
              </tr>
            </thead>
            <tbody>
              {all.map((c: any) => (
                <tr key={c.id} className={`click${c.id === openId ? ' on' : ''}`} aria-selected={c.id === openId || undefined} {...pressable(() => navigate(`contacts/${c.id}`))}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={sel.includes(c.id)} onChange={(e) => setSel(e.target.checked ? [...sel, c.id] : sel.filter((x) => x !== c.id))} aria-label={t('Wählen')} />
                  </td>
                  <td>
                    <strong>{name(c)}</strong> {c.dnd ? <Badge tone="red">DND</Badge> : null}
                    {c.company && <div className="muted small">{c.company}</div>}
                    {/* only shown in the narrow list next to an open contact (web/src/ios/ios.css) */}
                    {c.email && <div className="muted small md-sub">{c.email}</div>}
                  </td>
                  {col('email') && <td>{c.email}</td>}
                  {col('phone') && <td>{c.phone}</td>}
                  {col('tags') && (
                    <td>
                      <TagChips tags={c.tags} max={4} />
                    </td>
                  )}
                  {col('score') && <td>{leadScores.map[c.id] ? <ScoreBadge score={leadScores.map[c.id].score} label={leadScores.map[c.id].label} /> : <span className="muted">–</span>}</td>}
                  {col('source') && <td className="muted">{c.source}</td>}
                  {col('health') && <td>{scores[c.id] ? <HealthBadge {...scores[c.id]} compact /> : <span className="muted">–</span>}</td>}
                  {col('created') && <td className="muted">{d(c.created_at)}</td>}
                  <ExtraCells keys={visible} contact={c} fields={fields} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <Empty learn action={<button className="btn" onClick={() => setModal('new')}>{t('Ersten Kontakt anlegen')}</button>}>{t('Keine Kontakte gefunden.')}</Empty>
          <ElsewhereHint kind="contacts" />
        </>
      )}
      {data && <ListPager total={data.total} page={page} size={pageSize} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(0))} />}
      {modal === 'new' && <NewContact onClose={() => setModal('')} onSaved={(c) => (setModal(''), navigate(`contacts/${c.id}`))} />}
      {modal === 'import' && <ImportCsv onClose={() => setModal('')} onDone={reload} />}
    </>
  );
}

export function Composer({ contact, onSent, templates, chat, addon, extra, initial, draft }: { contact: any; onSent: () => void; templates?: any[]; chat?: boolean; addon?: (a: { channel: string; setDraft: (body: string, subject?: string) => void }) => ReactNode; extra?: ExtraChannel[]; initial?: string; draft?: ComposerDraft }) {
  const t = useT('contacts');
  // An SMS/WhatsApp draft (agent, MCP) opens in its channel when that channel is offered here (MsgDrafts.tsx).
  const draftOk = !!draft && (draft.channel === 'sms' || !!extra?.some((x) => x.key === draft.channel));
  const [channel, setChannel] = useState<string>((draftOk && draft!.channel) || initial || (chat ? 'chat' : contact.email ? 'email' : 'sms'));
  // Channels from other modules (WhatsApp, Messenger, Instagram) bring their own editor.
  const ext = extra?.find((x) => x.key === channel);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  // A new draft fills the composer only when nothing of one's own is typed, else it is offered (useDraftFill). A WhatsApp draft
  // in the open WhatsApp tab is the panel's business; with another module's tab open its text is unknown, so it only offers.
  const fill = useDraftFill(draftOk && !(ext && draft!.channel === channel) ? draft : undefined, ext ? ' ' : body, (d) => {
    setChannel(d.channel);
    if (d.channel === 'sms') setBody(d.body);
  });
  const [busy, setBusy] = useState(false);
  const tpl = (templates ?? []).filter((x) => x.channel === channel);
  const send = async () => {
    setBusy(true);
    const r = await act(() => api.post('/api/messages', { contact_id: contact.id, channel, subject, body, ignoreDnd: contact.dnd && channel !== 'chat' ? confirmAsk(t('Kontakt hat „Nicht stören“. Trotzdem senden?')) : false }));
    setBusy(false);
    if (r) {
      if (r.status === 'failed') toast(t('Nicht gesendet: {error}', { error: r.error }));
      else {
        toast(r.status === 'logged' ? t('Gespeichert (kein Versand-Anbieter eingerichtet)') : t('Gesendet'));
        if (draft && draft.channel === channel) await finishDraft(draft.id);
      }
      setBody('');
      setSubject('');
      onSent();
    }
  };
  return (
    <div className="composer" data-tour="composer">
      {draft && <DraftNote draft={draft} available={draftOk} onDiscarded={onSent} />}
      {fill.offer && <DraftOffer onTake={fill.take} />}
      <div className="row" style={{ alignItems: 'center' }}>
        <Tabs tabs={[...(chat ? [['chat', t('Chat')] as [string, string]] : []), ['email', t('E-Mail')], ['sms', t('SMS')], ...(extra ?? []).map((x) => [x.key, x.label] as [string, string])]} value={channel} onChange={setChannel} />
        {tpl.length > 0 && (
          <div style={{ width: 200 }}>
            <Select
              value=""
              placeholder={t('Vorlage einfügen…')}
              options={tpl.map((x) => [x.id, x.name])}
              onChange={(v) => {
                const hit = tpl.find((x) => x.id === v);
                if (hit) {
                  setSubject(hit.subject);
                  setBody(hit.body);
                }
              }}
            />
          </div>
        )}
        {!ext && addon?.({ channel, setDraft: (b, s) => (setBody(b), s && setSubject(s)) })}
      </div>
      {channel === 'email' && <Input value={subject} onChange={setSubject} placeholder={t('Betreff')} aria-label={t('Betreff')} />}
      {ext?.render(onSent, draft?.channel === channel ? draft : undefined)}
      {!ext && <Textarea value={body} onChange={setBody} placeholder={channel === 'chat' ? t('Antwort im Website-Chat') : channel === 'email' ? t('Nachricht an {to}', { to: contact.email || t('(keine E-Mail)') }) : t('SMS an {to}', { to: contact.phone || t('(keine Nummer)') })} aria-label={t('Nachricht')} rows={4} />}
      {!ext && <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        {/* the placeholder warning only when someone actually types one */}
        <small className="muted">{channel === 'sms' ? t('{chars} Zeichen · {sms} SMS', { chars: body.length, sms: Math.max(1, Math.ceil(body.length / 160)) }) : body.includes('{{') ? t('Platzhalter wie {{contact.first_name}} gehen hier nicht – nur in Workflows/Kampagnen.') : null}</small>
        <button className="btn" disabled={!body || busy} onClick={send}>
          {t('Senden')}
        </button>
      </div>}
    </div>
  );
}

/** GDPR erasure: everything about the person in every area; invoices, signed contracts, sent reminders and the agency's projects stay (unlinked). */
function PrivacyErase({ contact, onClose }: { contact: any; onClose: () => void }) {
  const t = useT('contacts');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const want = String(contact.email || contact.id).toLowerCase();
  const run = async () => {
    setBusy(true);
    const r = await act(() => api.post(`/api/contacts/${contact.id}/erase`, { confirm }), t('Kontakt nach DSGVO gelöscht'));
    setBusy(false);
    if (r) {
      onClose();
      navigate('contacts');
    }
  };
  return (
    <Modal
      title={t('Kontakt nach DSGVO löschen')}
      onClose={onClose}
      footer={
        <>
          <button className="btn secondary" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn danger" disabled={busy || confirm.trim().toLowerCase() !== want} onClick={run}>
            {t('Endgültig löschen')}
          </button>
        </>
      }
    >
      <p>{t('Löscht {name} in allen Bereichen: Nachrichten, Termine, Formulare und hochgeladene Dateien, Tickets, Community, Kurse, Partnerdaten, Tracking. Das lässt sich nicht rückgängig machen.', { name: contact.name })}</p>
      <p className="muted">{t('Rechnungen, unterschriebene Verträge und versandte Mahnungen bleiben erhalten (gesetzliche Aufbewahrung), ebenso Projekte, Retainer und Ratenpläne – nur ohne Verknüpfung zum Kontakt.')}</p>
      <Field label={contact.email ? t('Zur Bestätigung die E-Mail-Adresse eingeben') : t('Zur Bestätigung die Kontakt-ID eingeben')} hint={want}>
        <Input value={confirm} onChange={setConfirm} autoFocus />
      </Field>
    </Modal>
  );
}

/** "‹ 3/1804 ›": previous / next contact without going back to the list. */
function ContactPager({ id }: { id: string }) {
  const t = useT('contacts');
  const { data } = useLoad(() => api.get<{ ids: string[] }>(`/api/contacts?${sessionStorage.getItem('pghl.contactsQs') ?? ''}&only=ids`), [id]);
  const i = data?.ids.indexOf(id) ?? -1;
  if (!data || i < 0) return null;
  const step = (to: string | undefined, label: string, arrow: string) => (
    <button type="button" disabled={!to} title={label} aria-label={label} onClick={() => to && navigate(`contacts/${to}`)}>
      {arrow}
    </button>
  );
  return (
    <span className="cp-pager">
      <span>{i + 1}/{data.ids.length}</span>
      {step(data.ids[i - 1], t('Vorheriger Kontakt'), '‹')}
      {step(data.ids[i + 1], t('Nächster Kontakt'), '›')}
    </span>
  );
}

export function ContactDetail({ id }: { id: string }) {
  const t = useT('contacts');
  const { data: c, reload, setData } = useLoad(() => api.get(`/api/contacts/${id}`), [id]);
  const fields = useLoad(() => cached<any[]>('/api/custom-fields'), []);
  const msgs = useLoad(() => api.get<any[]>(`/api/contacts/${id}/messages`), [id]);
  const appts = useLoad(() => api.get<any[]>(`/api/appointments?contact_id=${id}&from=2000-01-01&to=2100-01-01`), [id]);
  const workflows = useLoad(() => cached<any[]>('/api/workflows'), []);
  const pipelines = useLoad(() => cached<any[]>('/api/pipelines'), []);
  const templates = useLoad(() => cached<any[]>('/api/templates'), []);
  const tags = useTags();
  const [tab, setTab] = useState('messages');
  const [sideTab, setSideTab] = useState<'activity' | 'associations' | 'opportunities' | 'tasks' | 'notes' | 'appointments' | 'documents' | 'payments' | 'followup' | null>('activity');
  const invoices = useLoad(() => api.get<any[]>('/api/invoices').catch(() => []), [id]);
  const [task, setTask] = useState({ title: '', due_at: '' });
  const [wf, setWf] = useState('');
  const [edit, setEdit] = useState<any>(null);
  const [erase, setErase] = useState(false);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [panel, setPanel] = useState('fields');
  const [find, setFind] = useState('');
  const [runTick, setRunTick] = useState(0);
  const found = (label: string) => label.toLowerCase().includes(find.trim().toLowerCase());
  const meta = useMetaComposer(c, msgs.data);
  // Notes from GoHighLevel, so the tab shows their number right away.
  useEffect(() => {
    api.post<{ added: number }>(`/api/contacts/${id}/ghl-notes`).then((r) => void (r.added && reload())).catch(() => undefined);
  }, [id]);
  if (!c) return <Spinner />;

  const save = async (patch: any) => {
    const r = await act(() => api.patch(`/api/contacts/${id}`, patch), t('Gespeichert'));
    if (r) setData({ ...c, ...r });
  };
  const isMain = (k: string) => (CONTACT_MAIN_FIELDS as readonly string[]).includes(k);
  const fieldInput = (k: string, l: string) => (
    <Field key={k} label={t(l)}>
      <Input value={edit[k]} onChange={(v) => setEdit({ ...edit, [k]: v })} type={k === 'date_of_birth' ? 'date' : 'text'} />
    </Field>
  );

  return (
    <>
      {erase && <PrivacyErase contact={c} onClose={() => setErase(false)} />}
      <Later>
        <ContactDupeBanner contactId={id} />
      </Later>
      <div className={`ghl-contact-shell${sideTab ? ' with-drawer' : ''}`}>
        <div className="ghl-contact-left">
          <div className="card" data-tour="contact-card">
          <div className="cp-head">
            <Link to="contacts" className="cp-back">
              <ArrowLeft size={18} /> {t('Kontaktdaten')}
            </Link>
            <ContactPager id={id} />
          </div>
          <div className="cp-box">
            <div className="cp-name">
              <span className="cp-avatar" aria-hidden="true">{String(c.name || '?').split(/\s+/).map((w: string) => w[0]).slice(0, 2).join('').toUpperCase()}</span>
              <h2>{c.name}</h2>
              <CallButton contactId={id} phone={c.phone} onStarted={() => (msgs.reload(), reload())} />
              <button
                className="btn small ghost"
                title={t('Löschen')}
                aria-label={t('Löschen')}
                onClick={async () => {
                  if (confirmAsk(t('Kontakt endgültig löschen?')) && (await act(() => api.del(`/api/contacts/${id}`), t('Gelöscht')))) navigate('contacts');
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
            <Field label={t('Zuständig')}>
              <ContactOwner contactId={id} value={c.assigned_to} onSaved={reload} />
            </Field>
            <Field label={t('Tags')} tour="contact-tags">
              <ContactTagInput value={c.tags} onChange={(v) => save({ tags: v })} suggestions={tags} />
            </Field>
          </div>
          <div className="cp-tabs" role="tablist">
            {([['fields', t('Alle Felder')], ['dnd', 'DND'], ['actions', t('Aktionen')]] as const).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={panel === k} className={panel === k ? 'on' : ''} onClick={() => setPanel(k)}>
                {label}
              </button>
            ))}
          </div>
          {panel === 'fields' && (
            <>
          <div className="row" style={{ gap: 8, marginBottom: 10 }}>
            <div className="grow">
              <Input value={find} onChange={setFind} placeholder={t('Felder suchen')} aria-label={t('Felder suchen')} />
            </div>
            {edit ? (
              <div className="actions">
                <button className="btn small secondary" onClick={() => setEdit(null)}>
                  {t('Abbrechen')}
                </button>
                <button className="btn small" onClick={async () => (await save(edit), setEdit(null))}>
                  {t('Speichern')}
                </button>
              </div>
            ) : (
              <button className="btn small secondary" onClick={() => setEdit({ ...Object.fromEntries(FIELDS.map(([k]) => [k, c[k] ?? ''])), custom: { ...c.custom } })}>
                {t('Bearbeiten')}
              </button>
            )}
          </div>
          {edit ? (
            <>
              {FIELDS.filter(([k]) => isMain(k)).map(([k, l]) => fieldInput(k, l))}
              {/* Einfach-Modus: address, birthday, source and custom fields behind "Weitere Felder" – open when one holds a value
                  (the source does not count: forms and imports set it, and the page head shows it anyway) */}
              <MoreFields id="contact-edit" values={[...FIELDS.filter(([k]) => !isMain(k) && k !== 'source').map(([k]) => edit[k])]} count={FIELDS.filter(([k]) => !isMain(k)).length}>
                {FIELDS.filter(([k]) => !isMain(k)).map(([k, l]) => fieldInput(k, l))}
              </MoreFields>
              {(fields.data ?? []).length > 0 && <hr />}
              <FieldFolders
                object="contact"
                fields={fields.data ?? []}
                render={(list) => (
                  <>
                    {list.map((f) =>
                      f.type === 'checkbox' ? (
                        <div key={f.id} className="field">
                          <Check checked={!!edit.custom[f.key]} onChange={(v) => setEdit({ ...edit, custom: { ...edit.custom, [f.key]: v } })} label={f.required || f.is_required ? `${f.label} *` : f.label} />
                          {f.description && <div className="muted small">{f.description}</div>}
                        </div>
                      ) : (
                        <Field key={f.id} label={f.required || f.is_required ? `${f.label} *` : f.label} hint={f.description || undefined}>
                          {f.type === 'select' ? (
                            <Select value={edit.custom[f.key]} onChange={(v) => setEdit({ ...edit, custom: { ...edit.custom, [f.key]: v } })} placeholder="–" options={f.options} />
                          ) : f.type === 'textarea' ? (
                            <Textarea value={edit.custom[f.key]} onChange={(v) => setEdit({ ...edit, custom: { ...edit.custom, [f.key]: v } })} />
                          ) : (
                            <Input value={edit.custom[f.key]} type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'email' ? 'email' : f.type === 'url' ? 'url' : 'text'} onChange={(v) => setEdit({ ...edit, custom: { ...edit.custom, [f.key]: v } })} />
                          )}
                        </Field>
                      ),
                    )}
                  </>
                )}
              />
            </>
          ) : (
            <>
              <div style={{ marginBottom: 10 }}>
                <Check checked={hideEmpty} onChange={setHideEmpty} label={t('Leere Felder ausblenden')} />
              </div>
              <FieldFolders
                object="contact"
                fields={(fields.data ?? []).filter((f) => found(f.label) && (!hideEmpty || (c.custom?.[f.key] !== undefined && c.custom?.[f.key] !== '' && c.custom?.[f.key] !== null)))}
                wrapLoose={(loose) => (
              <details className="cp-sec" open={find ? true : undefined}>
                <summary>{t('Kontakt')}</summary>
                <div className="cp-sec-body">
              {FIELDS.filter(([, l]) => found(t(l))).map(([k, l]) =>
                c[k] || !hideEmpty ? (
                  <div key={k} className="cp-field">
                    <div className="muted small">{t(l)}</div>
                    <div>
                      {!c[k] ? (
                        <span className="muted">–</span>
                      ) : k === 'email' ? (
                        <a href={`mailto:${c[k]}`}>{c[k]}</a>
                      ) : k === 'phone' ? (
                        <a href={`tel:${c[k]}`}>{c[k]}</a>
                      ) : (
                        c[k]
                      )}
                    </div>
                  </div>
                ) : null,
              )}
                  {loose}
                </div>
              </details>
                )}
                render={(list) => (
                  <>
                    {list.map((f) => {
                      const val = c.custom?.[f.key];
                      const has = val !== undefined && val !== '' && val !== null;
                      if (hideEmpty && !has) return null;
                      return (
                        <div key={f.id} className="cp-field">
                          <div className="muted small">
                            {f.label}
                            {!!(f.required || f.is_required) && ' *'}
                          </div>
                          <div>{has ? (f.type === 'checkbox' ? (val ? t('Ja') : t('Nein')) : String(val)) : <span className="muted">–</span>}</div>
                          {f.description && <div className="muted small">{f.description}</div>}
                        </div>
                      );
                    })}
                  </>
                )}
              />
            </>
          )}
            </>
          )}
          {panel === 'dnd' && (
            <div style={{ marginTop: 10 }}>
              <ContactDnd contactId={id} all={!!c.dnd} onAll={(v) => save({ dnd: v })} />
            </div>
          )}
          {panel === 'actions' && (
            <div style={{ marginTop: 10 }}>
              <h4>{t('Opportunities')}</h4>
              <ContactDeals contactId={id} externalId={c.external_id} pipelines={pipelines.data ?? []} />
              <hr />
              <h4>{t('Workflows & Sequenzen')}</h4>
              <ContactWorkflowRuns contactId={id} tick={runTick} />
          <Field label={t('In Workflow aufnehmen')} tour="contact-workflow">
            <div className="row">
              <div className="grow">
                <Select value={wf} onChange={setWf} placeholder={t('Workflow wählen…')} options={(workflows.data ?? []).filter((w) => w.status === 'active').map((w) => [w.id, w.name])} />
              </div>
              <button className="btn secondary" disabled={!wf} onClick={() => act(() => api.post(`/api/workflows/${wf}/enroll`, { contact_ids: [id] }), t('Aufgenommen')).then(() => (setRunTick((n) => n + 1), reload()))}>
                {t('Start')}
              </button>
            </div>
          </Field>
          <Later>
            <ContactSequences contactId={id} />
          </Later>
          <hr />
          <div className="actions" data-tour="contact-actions">
            <button className="btn small secondary" onClick={() => act(() => api.post('/api/reviews/request', { contact_id: id }), t('Bewertungsanfrage gesendet')).then(() => msgs.reload())}>
              <Icon name="reviews" /> {t('Bewertung anfragen')}
            </button>
            <button className="btn small secondary" onClick={async () => {
              const inv = await act(() => api.post('/api/invoices', { contact_id: id, items: [{ name: t('Leistung'), qty: 1, price_cents: 0 }] }));
              if (inv) navigate(`invoices/${inv.id}`);
            }}>
              <Icon name="invoices" /> {t('Rechnung')}
            </button>
            <CanvasPin kind="contact" id={id} name={c.name} />
            <a className="btn small secondary" data-tour="contact-privacy-export" href={`/api/contacts/${encodeURIComponent(id)}/privacy-export?locationId=${encodeURIComponent(localStorage.getItem('pghl.location') ?? '')}`}>
              {t('DSGVO-Auskunft')}
            </a>
            <button className="btn small secondary" data-tour="contact-privacy-erase" onClick={() => setErase(true)} title={t('In allen Bereichen löschen (Art. 17 DSGVO)')}>
              {t('DSGVO-Löschung')}
            </button>
          </div>
            </div>
          )}
          <div className="cp-foot">
          <div className="muted small">{t('Erstellt über: {source}', { source: c.source || '–' })}</div>
          <div className="muted small">{t('Erstellt am: {date}', { date: dt(c.created_at) })}</div>
          </div>
          </div>
        </div>

        <div className="ghl-contact-center">
          <div className="card" style={{ padding: 0 }} data-tour="contact-timeline">
            <div style={{ padding: '6px 14px 0' }}>
              <Tabs
                tabs={[
                  ['messages', t('Nachrichten ({n})', { n: msgs.data?.length ?? 0 })],
                  ['notes', t('Notizen ({n})', { n: c.notes.length })],
                  ['calls', 'Calls & voicemails'],
                  ['consent', t('Einwilligung')],
                ]}
                value={tab}
                onChange={setTab}
              />
            </div>
            <div style={{ padding: '0 14px 14px' }}>
              {tab === 'messages' && (
                <>
                  <div className="ghl-msgs">
                    {(msgs.data ?? []).map((m) => (
                      <div key={m.id} className={`bubble ${m.direction}${m.channel === 'call' ? ` call ${m.status}` : ''}`}>
                        {m.subject && (
                          <>
                            <strong>{m.subject}</strong>
                            <br />
                          </>
                        )}
                        {messageText(m.body)}
                        <MessageMedia m={m} />
                        {m.channel === 'call' && <CallInfo m={m} />}
                        <div className="meta">
                          <Icon name={channelIcon(m.channel)} size={12} /> {dt(m.created_at)} · {msgStatus(m.status)}
                          <MailEngagement m={m} />
                          {m.error ? ` – ${m.error}` : ''}
                        </div>
                      </div>
                    ))}
                    {!msgs.data?.length && <p className="muted">{t('Noch keine Nachrichten.')}</p>}
                  </div>
                  {meta.ready && <Composer key={c.id} contact={c} onSent={() => (msgs.reload(), reload())} templates={templates.data} extra={meta.extra} initial={meta.initial} addon={(a) => <AiComposerAddon contactId={c.id} {...a} />} />}
                </>
              )}
              {tab === 'notes' && <NotesPanel contactId={id} onChanged={reload} />}
              {tab === 'calls' && (
                <PageSuspense>
                  <ContactCalls contactId={id} />
                </PageSuspense>
              )}
              {tab === 'consent' && (
                <PageSuspense>
                  <ContactConsent contactId={id} />
                </PageSuspense>
              )}
            </div>
          </div>
        </div>

        {sideTab && (
          <aside className="ghl-contact-drawer card" aria-label={t('Contact sidebar panel')}>
            <div className="ghl-contact-drawer-head">
              <h3>
                {sideTab === 'activity'
                  ? t('Activity')
                  : sideTab === 'associations'
                    ? t('Associations')
                    : sideTab === 'opportunities'
                      ? t('Opportunities')
                      : sideTab === 'tasks'
                        ? t('Aufgaben ({n})', { n: c.tasks.filter((x: any) => !x.done).length })
                        : sideTab === 'notes'
                          ? t('Notizen ({n})', { n: c.notes.length })
                          : sideTab === 'appointments'
                            ? t('Termine')
                            : sideTab === 'documents'
                              ? t('Documents')
                              : sideTab === 'payments'
                                ? t('Payments')
                                : t('Follow-up')}
              </h3>
              <button type="button" className="btn small ghost" onClick={() => setSideTab(null)} aria-label={t('Close panel')}>
                <X size={16} />
              </button>
            </div>
            <div className="ghl-contact-drawer-body">
              {sideTab === 'activity' && (
                <>
                  <ul className="timeline">
                    {c.activities.map((a: any) => (
                      <li key={a.id}>
                        <span className="muted small" style={{ minWidth: 110 }}>
                          {dt(a.created_at)}
                        </span>
                        <span>{a.summary}</span>
                      </li>
                    ))}
                    {!c.activities?.length && <p className="muted small">{t('No activity yet.')}</p>}
                  </ul>
                  <ContactLeadScore contactId={id} />
                  <ContactAttribution contactId={id} />
                </>
              )}
              {sideTab === 'associations' && (
                <>
                  <AssociationsPanel type="contact" id={id} title={t('Firmen & Verknüpfungen')} exclude={['opportunity', 'task']} onChange={reload} />
                  <ContactService contactId={id} />
                  <ContactCourses contactId={id} />
                  <PluginPanels on="contact" entityId={id} />
                </>
              )}
              {sideTab === 'opportunities' && <ContactDeals contactId={id} externalId={c.external_id} pipelines={pipelines.data ?? []} />}
              {sideTab === 'tasks' && (
                <>
                  <div className="row" style={{ marginBottom: 10 }}>
                    <div className="grow">
                      <Input value={task.title} onChange={(v) => setTask({ ...task, title: v })} placeholder={t('Neue Aufgabe')} aria-label={t('Neue Aufgabe')} />
                    </div>
                    <div style={{ width: 140 }}>
                      <Input type="date" value={task.due_at} onChange={(v) => setTask({ ...task, due_at: v })} aria-label={t('Fällig am')} />
                    </div>
                    <button className="btn" disabled={!task.title} aria-label={t('Aufgabe anlegen')} onClick={() => act(() => api.post('/api/tasks', { ...task, contact_id: id, due_at: task.due_at ? new Date(task.due_at).toISOString() : null })).then(() => (setTask({ title: '', due_at: '' }), reload()))}>
                      +
                    </button>
                  </div>
                  {c.tasks.map((x: any) => (
                    <Check key={x.id} checked={!!x.done} onChange={(v) => act(() => api.patch(`/api/tasks/${x.id}`, { done: v })).then(reload)} label={<span style={{ textDecoration: x.done ? 'line-through' : '' }}>{x.title} {x.due_at && <span className="muted small">{t('bis {date}', { date: d(x.due_at) })}</span>}</span>} />
                  ))}
                  {!c.tasks?.length && <p className="muted small">{t('No tasks yet.')}</p>}
                </>
              )}
              {sideTab === 'notes' && <NotesPanel contactId={id} onChanged={reload} />}
              {sideTab === 'appointments' && (
                <>
                  {(appts.data ?? []).map((a) => (
                    <div key={a.id} style={{ marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid var(--line)' }}>
                      <div>{dt(a.start_at)}</div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4 }}>
                        <Badge tone={a.status === 'cancelled' || a.status === 'noshow' ? 'red' : a.status === 'showed' ? 'green' : 'blue'}>{APPT_STATUS[a.status] ? t(APPT_STATUS[a.status]) : a.status}</Badge>
                        <span className="muted small">{a.calendar_name}</span>
                      </div>
                    </div>
                  ))}
                  {!(appts.data ?? []).length && <p className="muted small">{t('No appointments yet.')}</p>}
                </>
              )}
              {sideTab === 'documents' && (
                <PageSuspense>
                  <ContactDocuments contactId={id} notes={c.notes ?? []} />
                </PageSuspense>
              )}
              {sideTab === 'payments' && (() => {
                const list = (invoices.data ?? []).filter((inv: any) => inv.contact_id === id);
                return (
                  <>
                    <div style={{ marginBottom: 10 }}>
                      <button
                        className="btn small"
                        onClick={async () => {
                          const inv = await act(() => api.post('/api/invoices', { contact_id: id, items: [{ name: t('Leistung'), qty: 1, price_cents: 0 }] }));
                          if (inv) navigate(`invoices/${inv.id}`);
                        }}
                      >
                        + {t('Rechnung')}
                      </button>
                    </div>
                    {list.map((inv: any) => (
                      <div key={inv.id} style={{ marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid var(--line)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <Link to={`invoices/${inv.id}`}><strong>{inv.number || inv.title || t('Rechnung')}</strong></Link>
                          <Badge tone={inv.status === 'paid' ? 'green' : inv.status === 'overdue' ? 'red' : 'gray'}>{inv.status}</Badge>
                        </div>
                        <div className="muted small">
                          {dt(inv.created_at)} · {((Number(inv.total_cents) || 0) / 100).toFixed(2)} {inv.currency || ''}
                        </div>
                      </div>
                    ))}
                    {!list.length && <p className="muted small">{t('No invoices or payments yet.')}</p>}
                  </>
                );
              })()}
              {sideTab === 'followup' && <ContactFollowUp contactId={id} />}
            </div>
          </aside>
        )}

        <nav className="ghl-contact-rail card" aria-label={t('Contact sections')}>
          {([
            ['activity', History, t('Activity')],
            ['associations', Network, t('Associations')],
            ['opportunities', Briefcase, t('Opportunities')],
            ['tasks', CheckSquare, t('Tasks')],
            ['notes', StickyNote, t('Notes')],
            ['appointments', Calendar, t('Appointments')],
            ['documents', FileText, t('Documents')],
            ['payments', DollarSign, t('Payments')],
            ['followup', Bell, t('Follow-up')],
          ] as const).map(([key, IconComp, label]) => (
            <button
              key={key}
              type="button"
              className={sideTab === key ? 'on' : ''}
              title={label}
              aria-label={label}
              aria-pressed={sideTab === key}
              onClick={() => setSideTab(sideTab === key ? null : key)}
            >
              <IconComp size={18} />
            </button>
          ))}
        </nav>
      </div>
    </>
  );
}
