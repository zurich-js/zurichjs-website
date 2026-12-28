/** The calendar file of a ticket, as Sane writes it. Its address holds the ticket's secret, as the page's does. */
import type { APIRoute } from 'astro';
import { loadCalendar, pageStatus, PRIVATE_HEADERS } from '../../../server/ticket-pages.ts';

export const prerender = false;

export const GET: APIRoute = async ({ request, params }) => {
  const file = await loadCalendar(request, params.token);
  return new Response(file.kind === 'found' ? file.data : 'We couldn’t load the calendar file. Open your ticket and try again.', {
    status: pageStatus(file),
    headers: {
      ...PRIVATE_HEADERS,
      ...(file.kind === 'found'
        ? { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="zurichjs.ics"' }
        : { 'content-type': 'text/plain; charset=utf-8' }),
    },
  });
};
