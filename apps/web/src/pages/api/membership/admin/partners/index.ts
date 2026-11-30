/**
 * Partner records for the admin area (server/partner-admin.ts).
 *   GET  → { ok, partners: [PartnerView] } (by name)
 *   POST { name, kinds, url?, tier?, current?, delisted?, description?, blurb?, allowReferrer?, logoBackground?,
 *          venueNames?, supportedEvents?: [{ event, role }] }
 *        → 200 { ok, partner } · 400 { error, field } · 409 { error, field, partner: { id, name } } the partner is there already
 */
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed, readJsonObject } from '../../../../../server/http.ts';
import { addPartner, nameTaken, parseNewPartner, partnerAdminRoute, partnerView, type PartnerDeps } from '../../../../../server/partner-admin.ts';

export const prerender = false;

export const handleAdminPartners = (request: Request, deps: PartnerDeps = {}) =>
  partnerAdminRoute(request, deps, async ({ partners }) => json(200, { ok: true, partners: (await partners.list()).map(partnerView) }), 'load the partners');

export const handleAddPartner = (request: Request, deps: PartnerDeps = {}) =>
  partnerAdminRoute(
    request,
    deps,
    async ({ partners, changed }) => {
      const body = await readJsonObject(request);
      if (!body) return fail(400, 'Send the partner as JSON.');
      const parsed = parseNewPartner(body);
      if (!parsed.ok) return fail(400, parsed.error, { field: parsed.field });
      const added = await addPartner(partners, parsed.value);
      if (added.taken) return nameTaken(partnerView(added.taken));
      await changed('partner added');
      return json(200, { ok: true, partner: partnerView({ ...added.created, logos: {} }) });
    },
    'add the partner',
  );

export const GET: APIRoute = ({ request }) => handleAdminPartners(request);
export const POST: APIRoute = ({ request }) => handleAddPartner(request);
export const ALL: APIRoute = () => methodNotAllowed('GET, POST');
