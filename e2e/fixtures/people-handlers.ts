/** What sponsor-people.spec.ts runs against: the real handlers and the in-memory store (bundled by people-server.ts). */
export { memoryStore } from '@zurichjs/sponsorship';
export { handleAdminSponsor } from '../../apps/web/src/pages/api/membership/admin/sponsors/[id]/index.ts';
export { handleContactRequestAnswer } from '../../apps/web/src/pages/api/membership/admin/sponsors/[id]/contact-requests/[rid].ts';
export { handleAdminSponsors } from '../../apps/web/src/pages/api/membership/admin/sponsors/index.ts';
export { handleContactRequest } from '../../apps/web/src/pages/api/sponsorship/contact-requests.ts';
export { handleSponsorMe } from '../../apps/web/src/pages/api/sponsorship/me.ts';
export { resetRateLimits } from '../../apps/web/src/server/rateLimit.ts';
export { ADMIN, NOW, env, newSponsor, world } from '../../apps/web/test/sponsor-faults.ts';
