/**
 * Upcoming meetups a one-meetup sponsorship can be for: published, dated, not cancelled or
 * postponed, from Sanity at request time (so a meetup added today can be chosen today).
 */
import type { Env } from './http.ts';
import { groqQuery } from './sanity.ts';
import type { Meetup } from './sponsor-route.ts';

const zurichDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date(iso));

export async function upcomingMeetups(env: Env, fetchImpl?: typeof fetch): Promise<Meetup[]> {
  const rows = await groqQuery(
    env,
    fetchImpl,
  )<{ _id: string; title: string; datetime: string }[]>(
    `*[_type == "events" && defined(datetime) && datetime > now() && !(status in ["cancelled", "postponed"])] | order(datetime asc)[0...12]{_id, title, datetime}`,
  );
  return rows.map((r) => ({ id: r._id, title: r.title, date: zurichDay(r.datetime) }));
}

export interface PublishedMeetup {
  /** The end of its address: /events/<slug>. */
  slug: string;
  title: string;
  date: string | null;
  /** Where it is, as the site reads it to find the host. */
  location: string | null;
  /** Its hosts or supporters are set in Sanity: the site then shows none of ours (withEventPartners). */
  ownHosts: boolean;
  ownSupporters: boolean;
}

/** Every published meetup, newest first. */
export async function publishedMeetups(env: Env, fetchImpl?: typeof fetch): Promise<PublishedMeetup[]> {
  const rows = await groqQuery(
    env,
    fetchImpl,
  )<{ slug: string; title: string; datetime: string | null; venue?: string | null; location?: string | null; ownHosts?: boolean | null; ownSupporters?: boolean | null }[]>(
    `*[_type == "events" && defined(id.current) && defined(title)] | order(datetime desc){
      "slug": id.current, title, datetime, "venue": venue.name, location,
      "ownHosts": count(hosts[defined(@->id.current)]) > 0,
      "ownSupporters": count(supporters[defined(partner->id.current)]) > 0
    }`,
  );
  return rows.map((r) => ({
    slug: r.slug,
    title: r.title,
    date: r.datetime ? zurichDay(r.datetime) : null,
    location: r.venue || r.location || null,
    ownHosts: r.ownHosts === true,
    ownSupporters: r.ownSupporters === true,
  }));
}
