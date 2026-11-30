/**
 * Bulk actions on more rows than one request may carry: the ids go to the existing bulk routes in batches, so access rules,
 * undo and validation stay the same. ponytail: driven by this tab – closing it stops after the current batch; a server job
 * would be needed to keep going without the page.
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from './i18n';
import { toastError } from './ui';

/** Small enough that one request does not hold the server for long. */
export const BATCH = 200;

export async function inBatches<R>(ids: string[], send: (part: string[]) => Promise<R>, onProgress: (done: number) => void, stopped: () => boolean): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < ids.length && !stopped(); i += BATCH) {
    out.push(await send(ids.slice(i, i + BATCH)));
    onProgress(Math.min(ids.length, i + BATCH));
    // A breath between batches, so other people's requests get their turn.
    if (i + BATCH < ids.length) await new Promise((r) => setTimeout(r, 150));
  }
  return out;
}

export function useBatches() {
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef(false);
  useEffect(() => () => void (stop.current = true), []);
  /** Runs every batch; undefined when one failed (the message says why, the progress how far it got). */
  const run = async <R,>(ids: string[], send: (part: string[]) => Promise<R>): Promise<R[] | undefined> => {
    stop.current = false;
    let done = 0;
    setProgress({ done, total: ids.length });
    try {
      return await inBatches(ids, send, (n) => setProgress({ done: (done = n), total: ids.length }), () => stop.current);
    } catch (e) {
      toastError(new Error(`${(e as Error).message} (${done} / ${ids.length})`));
      return undefined;
    } finally {
      setProgress(null);
    }
  };
  return { run, progress, cancel: () => void (stop.current = true) };
}

export function BatchProgress({ progress, onCancel }: { progress: { done: number; total: number } | null; onCancel: () => void }) {
  const t = useT('lists');
  if (!progress || progress.total <= BATCH) return null;
  return (
    <span className="row small" role="status" style={{ gap: 8, alignItems: 'center' }}>
      {progress.done.toLocaleString()} / {progress.total.toLocaleString()}
      <button type="button" className="btn small secondary" onClick={onCancel}>
        {t('Abbrechen')}
      </button>
    </span>
  );
}
