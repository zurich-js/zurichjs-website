/**
 * The board emails a member one of their certificates (template `membership-certificate`, the PDF attached)
 * and the audit log records it. Each request sends: the admin area asks before it does.
 *
 * POST /api/membership/admin/members/:id/certificates/:cid/send   {}
 *   200 { ok, to } · 404 · 409 the member has no email · 502 the email failed · 401 · 403 · 503
 */
import type { APIRoute } from 'astro';
import { randomUUID } from 'node:crypto';
import { adminRoute, type AdminDeps } from '../../../../../../../../server/admin-route.ts';
import { fail, json, methodNotAllowed } from '../../../../../../../../server/http.ts';
import { sendCertificate } from '../../../../../../../../server/membership-certificate.ts';

export const prerender = false;

const BOARD = { kind: 'board', id: 'admin' } as const;

export const handleSendCertificate = (request: Request, id: string, cid: string, deps: AdminDeps & { signature?: () => Promise<Uint8Array | null> } = {}) =>
  adminRoute(
    request,
    deps,
    async ({ env, store, origin }) => {
      const m = await store.get(id);
      const cert = m && (await store.certificates(m.id)).find((c) => c.id === cid);
      if (!m || !cert) return fail(404, 'This member has no such certificate.');
      if (!m.email) return fail(409, 'This member has no email address.');
      const { sent } = await sendCertificate(
        m,
        cert,
        'membership-certificate',
        { env, origin, fetch: deps.fetch, log: deps.log, signature: deps.signature },
        `member-certificate-resend:${cert.id}:${randomUUID()}`,
      );
      if (!sent) return fail(502, 'The email was not sent (email is not configured). Download the certificate and send it by hand.');
      await store.logEvent(m.id, 'certificate_sent', BOARD, { certificate: cert.number, to: m.email });
      return json(200, { ok: true, to: m.email });
    },
    'send the certificate',
  );

export const POST: APIRoute = ({ request, params }) => handleSendCertificate(request, String(params.id ?? ''), String(params.cid ?? ''));
export const ALL: APIRoute = () => methodNotAllowed('POST');
