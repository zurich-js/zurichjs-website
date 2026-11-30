/** Who hosts a meetup, from its location. On its own, so the admin area can show the site's own answer without loading the partner list. */
import type { Partner } from '@zurichjs/events';

const escapeRegExp = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a location has one of these names: whole words, any case, any spacing. */
export const namesVenue = (location: string, names: readonly string[]): boolean =>
  names.some((n) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(n).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu').test(location));

/** The partner an event's location names, if any. */
export function venueHost(venueName: string | undefined, partners: readonly Pick<Partner, 'id' | 'kinds' | 'venueNames'>[]): string | undefined {
  if (!venueName) return undefined;
  return partners.find((p) => p.kinds.includes('venue') && namesVenue(venueName, p.venueNames ?? []))?.id;
}
