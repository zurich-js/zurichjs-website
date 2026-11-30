/**
 * Partner records for the admin area (server/partner-admin.ts).
 *   GET  → { ok, partners: [PartnerView] (by name), groups: [PartnerGroup] (as the site lists them),
 *          open: { [partner id]: { id, companyName, status } } (a sponsorship that has not ended) }
 *   POST { name, kinds, url?, current?, delisted?, description?, blurb?, allowReferrer?, logoBackground?,
 *          venueNames?, supportedEvents?: [{ event, role }] }
 *        → 200 { ok, partner } · 400 { error, field } · 409 before the list is seeded
 *        · 409 { error, field, partner: { id, name }, same? } the partner is there already; `same`: exactly as sent
 *   POST { pastSponsor: true, name, partnerId? } → 200 { ok, partner } that partner, or the one with this name, or a
 *          new one, as a past sponsor (addPastSponsor)
 */
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed, readJsonObject } from '../../../../../server/http.ts';
import {
  addPartner,
  addPastSponsor,
  nameTaken,
  parseNewPartner,
  partnerAdminRoute,
  partnerGroups,
  partnerView,
  refusedByLock,
  sponsorships,
  type PartnerDeps,
} from '../../../../../server/partner-admin.ts';
import { NOT_SEEDED } from '../../../../../server/sponsor-input.ts';

export const prerender = false;

export const handleAdminPartners = (request: Request, deps: PartnerDeps = {}) =>
  partnerAdminRoute(
    request,
    deps,
    async ({ partners, store }) => {
      const [list, linked] = await Promise.all([partners.list(), sponsorships(store)]);
      const open = linked.flatMap(({ id, companyName, status, partnerId }) => (partnerId && status !== 'ended' ? [[partnerId, { id, companyName, status }] as const] : []));
      return json(200, { ok: true, partners: list.map(partnerView), groups: partnerGroups(list, linked), open: Object.fromEntries(open) });
    },
    'load the partners',
  );

export const handleAddPartner = (request: Request, deps: PartnerDeps = {}) =>
  partnerAdminRoute(
    request,
    deps,
    async ({ partners, changed }) => {
      const body = await readJsonObject(request);
      if (!body) return fail(400, 'Send the partner as JSON.');
      const past = body.pastSponsor === true;
      const parsed = parseNewPartner(past ? { name: body.name, kinds: ['sponsor'] } : body);
      if (!parsed.ok) return fail(400, parsed.error, { field: parsed.field });
      // A partner added before the seed would keep the seed from adding the real one.
      if ((await partners.list()).length === 0) return fail(409, NOT_SEEDED);
      if (past) {
        const r = await addPastSponsor(partners, parsed.value, typeof body.partnerId === 'string' ? body.partnerId : undefined);
        if (r.refused) return r.refused;
        if (r.saved) await changed(r.saved);
        return json(200, { ok: true, partner: partnerView(r.partner) });
      }
      const refused = refusedByLock(parsed.value, parsed.value);
      if (refused) return refused;
      const added = await addPartner(partners, parsed.value);
      if (added.taken) return nameTaken(partnerView(added.taken), added.same);
      await changed('partner added');
      return json(200, { ok: true, partner: partnerView({ ...added.created, logos: {} }) });
    },
    'add the partner',
  );

export const GET: APIRoute = ({ request }) => handleAdminPartners(request);
export const POST: APIRoute = ({ request }) => handleAddPartner(request);
export const ALL: APIRoute = () => methodNotAllowed('GET, POST');
