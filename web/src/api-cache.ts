/** Answers of rarely changing lists, kept for a minute and dropped as soon as this tab saves something. */
import { api, currentLocation } from './api';

const cache = new Map<string, { at: number; value: Promise<any> }>();
const CACHE_MS = 60_000;
/** Heartbeats and usage counters are POSTs that change none of those lists. */
const HARMLESS = /^\/api\/(presence|nav\/usage)/;

if (typeof window !== 'undefined')
  // api.ts announces every successful write.
  window.addEventListener('pghl:saved', (e) => {
    if (!HARMLESS.test((e as CustomEvent<{ path: string }>).detail.path)) cache.clear();
  });

export function cached<T = any>(path: string): Promise<T> {
  const key = `${currentLocation()} ${path}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = api.get<T>(path);
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}
