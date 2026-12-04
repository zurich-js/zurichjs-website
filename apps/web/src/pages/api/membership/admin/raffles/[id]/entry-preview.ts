/**
 * The board's preview of a raffle's entry page (docs/domains/sponsorship/raffles.md, "Preview").
 *   GET → 200 { ok, raffle: PublicRaffleView, preview: { opened, rulesApproved } } · 401 · 404
 * Before entries open: the page as entrants will see it, with the questions as they are now, the
 * rules approved now, and entries closing at the end of the meetup day. After: the page as it is.
 * Nothing can be entered from a preview; /raffle?r=<id>&preview=1 shows it to a signed-in board member.
 */
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed } from '../../../../../../server/http.ts';
import { previewRaffleView, raffleStore, rulesGate, sharingGate } from '../../../../../../server/raffle.ts';
import { sponsorAdminRoute, type SponsorAdminDeps } from '../../../../../../server/sponsor-admin.ts';

export const prerender = false;

export const handleRafflePreview = (request: Request, id: string, deps: SponsorAdminDeps = {}) =>
  sponsorAdminRoute(
    request,
    deps,
    async ({ env, store, policy }) => {
      const raffles = deps.raffles ?? raffleStore(env);
      const r = await raffles.get(id);
      if (!r || r.stage === 'discarded') return fail(404, 'No such raffle.');
      const sponsor = await store.get(r.sponsorId);
      const rules = rulesGate(policy);
      const sharing = sharingGate(policy, r);
      return json(200, {
        ok: true,
        raffle: previewRaffleView(r, sponsor?.companyName ?? 'a sponsor', rules.open ? rules.url : null, sharing.open ? sharing.noticeUrl : null),
        preview: { opened: !!r.openedAt, rulesApproved: rules.open },
      });
    },
    'preview the raffle',
  );

export const GET: APIRoute = ({ request, params }) => handleRafflePreview(request, String(params.id ?? ''));
export const ALL: APIRoute = () => methodNotAllowed('GET');
