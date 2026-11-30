/** Every published meetup, past and upcoming, for the partner form. GET → { ok, meetups: [{ slug, title, date, location, ownHosts, ownSupporters }] }, newest first. */
import type { APIRoute } from 'astro';
import { json, methodNotAllowed } from '../../../../server/http.ts';
import { sponsorAdminRoute, type SponsorAdminDeps } from '../../../../server/sponsor-admin.ts';
import { publishedMeetups } from '../../../../server/sponsor-meetups.ts';

export const prerender = false;

export const handlePublishedMeetups = (request: Request, deps: SponsorAdminDeps = {}) =>
  sponsorAdminRoute(request, deps, async ({ env, lifecycle }) => json(200, { ok: true, meetups: await publishedMeetups(env, lifecycle.fetch) }), 'load the meetups');

export const GET: APIRoute = ({ request }) => handlePublishedMeetups(request);
export const ALL: APIRoute = () => methodNotAllowed('GET');
