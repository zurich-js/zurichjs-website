/** Sane's webhook: queues a rebuild when an event or its tickets change there (server/sane-webhook.ts). */
import type { APIRoute } from 'astro';
import { acceptSaneEvent } from '../../../server/sane-webhook.ts';
import { queueRebuild } from '../../../server/sponsor-rebuild.ts';

export const prerender = false;

export const ALL: APIRoute = ({ request }) => acceptSaneEvent(request, { queue: queueRebuild });
