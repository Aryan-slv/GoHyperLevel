import { useEffect, useState } from 'react';
import { useSession } from './session';

/** Live clock in the sub-account's time zone (the one the dialer, calendar and automations use). */
export function LocationClock() {
  const session = useSession();
  const tz = session.locations.find((l) => l.id === session.locationId)?.timezone || 'Europe/Berlin';
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const i = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(i);
  }, []);
  let time = '';
  let zone = tz;
  try {
    time = new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(now);
    zone = new Intl.DateTimeFormat(undefined, { timeZone: tz, timeZoneName: 'short' }).formatToParts(now).find((p) => p.type === 'timeZoneName')?.value ?? tz;
  } catch {
    return null; // not a valid zone name
  }
  return (
    <span className="muted small" title={tz} style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
      {time} {zone}
    </span>
  );
}
