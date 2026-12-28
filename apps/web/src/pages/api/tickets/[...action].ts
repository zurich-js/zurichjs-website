/** Tickets on this site (docs/domains/events/api.md). All of it is in server/tickets.ts. */
import type { APIRoute } from 'astro';
import { ticketsApi } from '../../../server/tickets.ts';

export const prerender = false;

export const ALL: APIRoute = ({ request, params }) => ticketsApi(request, params.action ?? '');
