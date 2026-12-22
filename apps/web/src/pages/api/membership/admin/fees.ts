/**
 * Processing-fee settings for the board: the fee gate with the card tariff in force.
 *   GET → { ok, gate: { open, reason? , policyVersion?, tariff? } }
 * The tariff is set in a migration, and the fee policy in sponsor-policy.ts, never here.
 */
import type { APIRoute } from 'astro';
import { json, methodNotAllowed } from '../../../../server/http.ts';
import { sponsorAdminRoute, type SponsorAdminDeps } from '../../../../server/sponsor-admin.ts';
import { currentGate, feeStore, gateView } from '../../../../server/sponsor-fees.ts';

export const prerender = false;

export const handleFees = (request: Request, deps: SponsorAdminDeps = {}) =>
  sponsorAdminRoute(
    request,
    deps,
    async ({ env, policy }) => json(200, { ok: true, gate: gateView(await currentGate(deps.fees ?? feeStore(env), policy)) }),
    'load the fee settings',
  );

export const GET: APIRoute = ({ request }) => handleFees(request);
export const ALL: APIRoute = () => methodNotAllowed('GET');
