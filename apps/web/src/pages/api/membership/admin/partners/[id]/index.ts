/**
 * One partner record for the admin area.
 *   GET  → { ok, partner, sponsorships: [{ id, companyName, status, tierName, ran }] } (the sponsorships linked to it)
 *   POST { name?, url?, kinds?, tier?, current?, delisted?, description?, blurb?, allowReferrer?, logoBackground?,
 *          venueNames?, supportedEvents?, updatedAt? } → { ok, partner } · 400 { error, field } · 409 { error, field, partner } the name is another partner's
 *        · 409 { error, stale: true } it was saved since `updatedAt`. Fields that are not sent stay as they are.
 */
import { StalePartner, tierInfo } from '@zurichjs/sponsorship';
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed, readJsonObject } from '../../../../../../server/http.ts';
import { nameTaken, parsePartner, partnerNamed, partnerAdminRoute, partnerView, refusedByLock, sponsorships, type PartnerDeps } from '../../../../../../server/partner-admin.ts';

export const prerender = false;

export const handleAdminPartner = (request: Request, id: string, deps: PartnerDeps = {}) =>
  partnerAdminRoute(
    request,
    deps,
    async ({ partners, store }) => {
      const p = await partners.get(id);
      if (!p) return fail(404, 'No such partner.');
      const linked = (await sponsorships(store)).filter((s) => s.partnerId === p.id);
      return json(200, {
        ok: true,
        partner: partnerView(p),
        sponsorships: linked.map((s) => ({ id: s.id, companyName: s.companyName, status: s.status, tierName: tierInfo(s.tier).name, ran: s.ran })),
      });
    },
    'load the partner',
  );

export const handleUpdatePartner = (request: Request, id: string, deps: PartnerDeps = {}) =>
  partnerAdminRoute(
    request,
    deps,
    async ({ partners, changed }) => {
      const before = await partners.get(id);
      if (!before) return fail(404, 'No such partner.');
      const body = await readJsonObject(request);
      if (!body) return fail(400, 'Send the changes as JSON.');
      const parsed = parsePartner(body);
      if (!parsed.ok) return fail(400, parsed.error, { field: parsed.field });
      const { name, current, delisted } = parsed.value;
      const refused = refusedByLock({ id, name: name ?? before.name }, parsed.value, before);
      if (refused) return refused;
      const taken = name && name !== before.name ? await partnerNamed(partners, name, id) : undefined;
      if (taken) return nameTaken(partnerView(taken));
      if (current && before.delisted && delisted === undefined) return fail(400, 'They are hidden. Choose how they are shown.', { field: 'shown' });
      // Only a sponsor has a tier.
      if (before.tier && !(parsed.value.kinds ?? before.kinds).includes('sponsor')) parsed.value.tier = null;
      try {
        await partners.update(id, parsed.value, typeof body.updatedAt === 'string' ? body.updatedAt : undefined);
      } catch (cause) {
        if (!(cause instanceof StalePartner)) throw cause;
        return fail(409, 'Someone else changed this partner. Reload to see it.', { stale: true });
      }
      await changed('partner changed');
      return json(200, { ok: true, partner: partnerView((await partners.get(id))!) });
    },
    'save the partner',
  );

export const GET: APIRoute = ({ request, params }) => handleAdminPartner(request, String(params.id ?? ''));
export const POST: APIRoute = ({ request, params }) => handleUpdatePartner(request, String(params.id ?? ''));
export const ALL: APIRoute = () => methodNotAllowed('GET, POST');
