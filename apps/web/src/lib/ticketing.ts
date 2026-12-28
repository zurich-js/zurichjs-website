import { chainTicketing, meetupTicketing, onSiteTicketing, saneTicketing } from '@zurichjs/events';

/** Meetup group page: RSVP announcements and follow link. */
export const MEETUP_GROUP_URL = 'https://www.meetup.com/zurich-js/';

/**
 * Events of the site's own organisation on Sane get tickets on their page here. Events linked to
 * another organisation there offer a free ticket on Sane while its registration is open. Every
 * other event hands off to Meetup (docs/domains/events/overview.md). Safe to import in islands.
 */
export const ticketing = chainTicketing(onSiteTicketing, saneTicketing, meetupTicketing(MEETUP_GROUP_URL));
