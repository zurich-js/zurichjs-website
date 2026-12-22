import { ordinal, zurichWallTime } from '@zurichjs/events';

/** Meetups are planned in Zurich local time; Sanity stores UTC. */
const ZONE = 'Europe/Zurich';

/** "2026-12-09" + "18:30" (Zurich) → "2026-12-09T17:30:00.000Z". Handles summer time. */
export const zurichToUtcIso = (date: string, time: string): string => zurichWallTime(date, time).toISOString();

/** The day in Zurich, "2026-12-09". */
export const zurichDate = (iso: string): string => new Date(iso).toLocaleDateString('en-CA', { timeZone: ZONE });
/** The time of day in Zurich, "18:30". */
export const zurichTime = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "2026-12-09T17:30:00.000Z" → "Wed 9th Dec 2026, 18:30" in Zurich. */
export function formatZurich(iso: string): string {
  const d = new Date(iso);
  const p = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, ...o }).format(d);
  const date = `${p({ weekday: 'short' })} ${ordinal(p({ day: 'numeric' }))} ${p({ month: 'short' })} ${p({ year: 'numeric' })}`;
  return `${date}, ${zurichTime(iso)}`;
}
