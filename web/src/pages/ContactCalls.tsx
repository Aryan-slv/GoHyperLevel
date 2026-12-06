import { api, dt } from '../api';
import { Badge, Empty, Spinner, useLoad } from '../ui';
import { Recording, mmss } from './Calls';

/** The calls tab of a contact: every call and voicemail with its recording, length, transcript and AI summary. */

function Summary({ id }: { id: string }) {
  const d = useLoad(() => api.get<any>(`/api/call-intel/${encodeURIComponent(id)}`), [id]);
  const r = d.data;
  if (!r) return <span className="muted small">…</span>;
  if (r.status === 'failed') return <p className="muted small">Analysis failed: {r.error}</p>;
  if (r.status !== 'done') return <p className="muted small">Analysing…</p>;
  return (
    <div>
      {r.summary && <p style={{ margin: '6px 0' }}><strong>Summary:</strong> {r.summary}</p>}
      {r.next_step && <p style={{ margin: '6px 0' }}><strong>Next step:</strong> {r.next_step}</p>}
      {r.sentiment?.overall && <Badge tone="gray">{r.sentiment.overall}</Badge>}
      {r.transcript && (
        <details style={{ marginTop: 6 }}>
          <summary className="muted small">Full transcript</summary>
          <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>
            {r.utterances?.length ? r.utterances.map((u: any, i: number) => <div key={i}><strong>{u.speaker}:</strong> {u.text}</div>) : r.transcript}
          </div>
        </details>
      )}
    </div>
  );
}

export function ContactCalls({ contactId }: { contactId: string }) {
  const { data } = useLoad(() => api.get<any>(`/api/calls?contact_id=${encodeURIComponent(contactId)}&limit=100`), [contactId]);
  if (!data) return <Spinner />;
  const calls: any[] = data.calls ?? [];
  if (!calls.length) return <Empty>No calls or voicemails yet.</Empty>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 520, overflowY: 'auto', padding: '8px 0' }}>
      {calls.map((c) => {
        const voicemail = c.status === 'voicemail';
        const secs = voicemail ? c.recording_duration : c.answered ? c.duration : c.recording_duration;
        return (
          <div key={c.id} className="card" style={{ padding: 12 }}>
            <div className="row">
              <strong className="grow">{voicemail ? 'Voicemail' : `${c.direction === 'in' ? 'Incoming' : 'Outgoing'} call`}{secs ? ` (${mmss(secs)})` : ''}</strong>
              <span className="muted small">{dt(c.started_at)} · {c.status}</span>
            </div>
            {c.has_recording && <Recording call={c} />}
            {c.intel_id ? <Summary id={c.intel_id} /> : c.transcription ? <p style={{ margin: '6px 0' }}>{c.transcription}</p> : <p className="muted small">{c.has_recording ? 'No transcript yet.' : 'Not recorded.'}</p>}
          </div>
        );
      })}
    </div>
  );
}
