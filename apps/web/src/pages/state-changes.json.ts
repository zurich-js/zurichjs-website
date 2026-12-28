/**
 * The next moments this build goes stale: doors (open → live) and doors + 48 h
 * (live → past) of every upcoming event. Read by netlify/functions/scheduled-rebuild.mts.
 * `tickets` is what Sane said about each upcoming event of the site's own organisation, for its webhook
 * (server/sane-webhook.ts); a site without one has no such field.
 * Not linked, not in the sitemap; robots.txt does not need to hide it.
 */
import type { APIRoute } from 'astro';
import { stateChangeTimes } from '@zurichjs/events';
import { BUILD_TIME, content } from '~/lib/content';

export const GET: APIRoute = async () => {
  const { events, sane } = await content();
  const body = {
    builtAt: BUILD_TIME.toISOString(),
    times: stateChangeTimes(events, BUILD_TIME).map((d) => d.toISOString()),
    ...(Object.keys(sane.states).length ? { tickets: sane.states } : {}),
  };
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json; charset=utf-8' } });
};
