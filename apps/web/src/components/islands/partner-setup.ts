/**
 * The rules of the partner form (PartnersAdmin.tsx), without the form: how a partner is shown, what a
 * sponsorship decides instead of the board, and what is left to set up. All of it is computed from the
 * partner, so nothing here is stored.
 */
import { venueHost, namesVenue } from '@zurichjs/content/venue';
import { isRunning, type PartnerKind, type Status } from '@zurichjs/sponsorship';
import type { PartnerView } from '../../server/partner-admin.ts';
import type { PublishedMeetup } from '../../server/sponsor-meetups.ts';
import type { Published } from './SupportedMeetups.tsx';

export type Shown = 'current' | 'past' | 'hidden';
export const SHOWN_LABEL: Record<Shown, string> = { current: 'Current supporter', past: 'Past supporter', hidden: 'Hidden' };
export const SHOWN = Object.keys(SHOWN_LABEL) as Shown[];

type Flags = Pick<PartnerView, 'current' | 'delisted'>;
export const shownOf = (p: Flags): Shown => (p.delisted ? 'hidden' : p.current ? 'current' : 'past');
export const flagsOf = (s: Shown): Flags => ({ current: s === 'current', delisted: s === 'hidden' });

/**
 * What their sponsorships decide (applySponsorships in packages/content): a running one makes them
 * current. Someone who is only a sponsor is a past one without it: it ended (`ended`), it has not
 * started (`starting`), or there is none (`none`). `waiting`: an invitation made the partner, and
 * nothing is chosen until the sponsorship starts. Null: the board chooses, for their other roles.
 */
export type Decided = 'running' | 'ended' | 'starting' | 'none' | 'waiting' | null;
type Linked = readonly { status: Status; ran: boolean }[];
export function decidedBy(kinds: readonly PartnerKind[], sponsorships: Linked): Decided {
  if (sponsorships.some((s) => isRunning(s.status))) return 'running';
  if (!kinds.every((k) => k === 'sponsor')) return null;
  if (sponsorships.some((s) => s.status === 'ended' && s.ran)) return 'ended';
  const pending = sponsorships.some((s) => s.status === 'pending');
  if (kinds.length === 0) return pending ? 'waiting' : null;
  return pending ? 'starting' : 'none';
}

/** A sponsorship is missing: they are a sponsor, or were one, and none runs or waits. */
export const needsSponsorship = (kinds: readonly PartnerKind[], sponsorships: Linked) =>
  sponsorships.every((s) => s.status === 'ended') && (kinds.includes('sponsor') || sponsorships.some((s) => s.ran));

/** The add-sponsor form (SponsorsAdmin.tsx), with this partner and company filled in. */
export const addSponsorshipHref = (p: Pick<PartnerView, 'id' | 'name'>) => `/admin/sponsors?${new URLSearchParams({ add: 'new', partner: p.id, company: p.name })}`;

/** How the site shows them now; null while it shows them nowhere. */
export function shownNow(p: Flags & { kinds: readonly PartnerKind[] }, decided: Decided): Shown | null {
  if (p.delisted) return 'hidden';
  if (decided === 'running') return 'current';
  if (decided === 'ended' || decided === 'starting' || decided === 'none') return 'past';
  return p.kinds.length === 0 ? null : shownOf(p);
}

/** The meetups these names make a partner the host of, those another partner is already the host of, and those with their own hosts in Sanity. */
export function hostOf(id: string, names: string[], meetups: readonly PublishedMeetup[], partners: readonly PartnerView[]) {
  const me = { id, kinds: ['venue' as const], venueNames: names };
  const all = partners.some((p) => p.id === id) ? partners.map((p) => (p.id === id ? me : p)) : [...partners, me];
  const matched = meetups.filter((m) => m.location && namesVenue(m.location, names));
  const named = matched.filter((m) => !m.ownHosts);
  const host = (m: PublishedMeetup) => venueHost(m.location ?? undefined, all);
  return {
    hosts: named.filter((m) => host(m) === id),
    taken: named.filter((m) => host(m) !== id).map((m) => ({ ...m, by: all.find((p) => p.id === host(m)) as PartnerView })),
    own: matched.filter((m) => m.ownHosts),
  };
}

export type SetupItem = { key: 'logo' | 'shown' | 'website' | 'host'; done: boolean; text: string; action?: string };

/** What is left to set up, in order. Nothing for a hidden partner: the site does not show them. */
export function setupItems(p: PartnerView, decided: Decided, { meetups, failed }: Pick<Published, 'meetups' | 'failed'>, partners: readonly PartnerView[]): SetupItem[] {
  if (p.delisted) return [];
  const shown = shownNow(p, decided);
  const items: SetupItem[] = [
    p.logos.colour
      ? { key: 'logo', done: true, text: 'The logo is uploaded.' }
      : { key: 'logo', done: false, text: 'No colour logo yet. The site shows their name instead.', action: 'Upload the logo' },
    shown
      ? { key: 'shown', done: true, text: `Shown as a ${SHOWN_LABEL[shown].toLowerCase()}.` }
      : decided === 'waiting'
        ? { key: 'shown', done: true, text: 'Shown as a sponsor once their sponsorship starts.' }
        : { key: 'shown', done: false, text: 'Not shown on the site yet.', action: 'Choose what they do' },
    p.url
      ? { key: 'website', done: true, text: 'Their website is added.' }
      : { key: 'website', done: false, text: 'No website yet. Their logo links nowhere.', action: 'Add the website' },
  ];
  if (!p.kinds.includes('venue')) return items;
  if (!meetups) items.push({ key: 'host', done: false, text: failed ? 'The meetups did not load, so the host name is not checked.' : 'Checking the meetups…' });
  else {
    const { hosts } = hostOf(p.id, p.venueNames, meetups, partners);
    const stated = p.supportedEvents.some((s) => s.role === 'venue' && meetups.some((m) => m.slug === s.event && !m.ownSupporters));
    items.push(
      hosts.length || stated
        ? { key: 'host', done: true, text: hosts.length ? `Host of: ${titles(hosts)}.` : 'Named as the host on a meetup they supported.' }
        : { key: 'host', done: false, text: 'Not matched to a meetup yet.', action: 'Check the host name' },
    );
  }
  return items;
}

/** The first three titles, and how many more there are. */
export function titles(meetups: readonly { title: string }[]): string {
  const first = meetups.slice(0, 3).map((m) => m.title);
  return meetups.length > 3 ? `${first.join(', ')} and ${meetups.length - 3} more` : first.join(', ');
}
