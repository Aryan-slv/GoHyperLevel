import { useState } from 'react';
import { api } from '../api';
import { useT } from '../i18n';
import { Select, toast, useLoad } from '../ui';

/** Contact list bulk bar: give the selected contacts one owner, or take it away (modules/contact-bulk-owner.ts). */
export function ContactBulkOwner({ ids, onDone, run, confirm }: { ids: string[]; onDone: () => void; run: <R>(ids: string[], send: (part: string[]) => Promise<R>) => Promise<R[] | undefined>; confirm: () => boolean }) {
  const t = useT('crmgaps');
  const users = useLoad(() => api.get<{ id: string; name: string }[]>('/api/location-users').catch(() => []), []);
  const [owner, setOwner] = useState('');
  const assign = async () => {
    if (!confirm()) return;
    const r = await run(ids, (part) => api.post<{ count: number }>('/api/contacts/bulk-owner', { ids: part, assigned_to: owner === '-' ? null : owner }));
    if (r) {
      toast(t.plural(r.reduce((n, x) => n + x.count, 0), { one: '{n} Kontakt neu zugewiesen', other: '{n} Kontakte neu zugewiesen' }));
      setOwner('');
      onDone();
    }
  };
  return (
    <>
      <div style={{ width: 180 }}>
        <Select value={owner} onChange={setOwner} placeholder={t('Zuständig setzen…')} aria={t('Zuständige Person für die Auswahl')} options={[...(users.data ?? []).map((u) => [u.id, u.name] as [string, string]), ['-', t('Ohne Zuständigen')]]} />
      </div>
      <button className="btn small secondary" disabled={!owner} onClick={assign}>
        {t('Zuweisen')}
      </button>
    </>
  );
}
