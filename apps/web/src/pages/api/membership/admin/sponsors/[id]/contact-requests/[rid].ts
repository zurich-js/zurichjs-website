/**
 * Answer a sponsor's request for a person.
 * POST { action: 'add', role? (default other), sendEmail? (default true) } → 200 { ok, contact, added, emailed }
 *        The contact and the resolved request are one step. `added` is false when they were a contact
 *        already; the email goes out either way, once per request (the request's id is its key).
 * POST { action: 'decline' } → 200 { ok }, nobody is emailed
 *   400 · 404 · 409 (answered already; the sponsorship ended; the email belongs to another sponsor, the request stays open)
 */
import { DuplicateContact, NotFound } from '@zurichjs/sponsorship';
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed, readJsonObject } from '../../../../../../../server/http.ts';
import { contactView } from '../../../../../../../server/sponsor.ts';
import { BOARD, sendInvitation, sponsorAdminRoute, type SponsorAdminDeps } from '../../../../../../../server/sponsor-admin.ts';
import { parseRole } from '../../../../../../../server/sponsor-input.ts';

export const prerender = false;

export const handleContactRequestAnswer = (request: Request, id: string, rid: string, deps: SponsorAdminDeps = {}) =>
  sponsorAdminRoute(
    request,
    deps,
    async ({ store, lifecycle }) => {
      const s = await store.get(id);
      if (!s) return fail(404, 'No such sponsor.');
      const body = (await readJsonObject(request)) ?? {};
      try {
        if (body.action === 'decline') {
          await store.declineContactRequest(s.id, rid, BOARD);
          return json(200, { ok: true });
        }
        if (body.action !== 'add') return fail(400, 'Add or decline this person.', { field: 'action' });
        if (s.status === 'ended') return fail(409, 'This sponsorship has ended.');
        const role = parseRole(body.role);
        if (!role.ok) return fail(400, role.error, { field: role.field });
        const { contact, added } = await store.fulfilContactRequest(s.id, rid, role.value, BOARD);
        let emailed = 0;
        try {
          if (body.sendEmail !== false) emailed = await sendInvitation(s, [contact], null, lifecycle, { requestId: rid, requested: true });
        } catch (cause) {
          console.error(`[sponsorship-admin] invitation for contact ${contact.id} not sent`, cause);
        }
        return json(200, { ok: true, contact: contactView(contact), added, emailed });
      } catch (cause) {
        if (cause instanceof NotFound) return fail(404, 'No such request.');
        if (cause instanceof DuplicateContact) return fail(409, 'That email already belongs to another sponsor. The request stays open.', { field: 'email' });
        throw cause;
      }
    },
    'answer the request',
  );

export const POST: APIRoute = ({ request, params }) => handleContactRequestAnswer(request, String(params.id ?? ''), String(params.rid ?? ''));
export const ALL: APIRoute = () => methodNotAllowed('POST');
