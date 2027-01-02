import type { APIRoute } from 'astro';
import { BUILD_TIME, SITE } from '~/lib/content';

/** Where to report a security problem (RFC 9116). It expires a year after the build, so an abandoned copy stops counting. */
export const GET: APIRoute = () => {
  const expires = new Date(BUILD_TIME);
  expires.setUTCFullYear(expires.getUTCFullYear() + 1);
  const lines = [`Contact: mailto:${SITE.email}`, `Expires: ${expires.toISOString()}`, 'Canonical: https://zurichjs.com/.well-known/security.txt'];
  return new Response(`${lines.join('\n')}\n`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
