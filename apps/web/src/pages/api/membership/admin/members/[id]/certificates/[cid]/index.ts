/**
 * The board downloads one of a member's certificates as a PDF, rendered as issued and signed.
 *
 * GET /api/membership/admin/members/:id/certificates/:cid
 *   200 application/pdf · 404 · 401 · 503 · 502
 */
import type { APIRoute } from 'astro';
import { adminRoute, type AdminDeps } from '../../../../../../../../server/admin-route.ts';
import { fail, methodNotAllowed } from '../../../../../../../../server/http.ts';
import { certificateFilename, certificatePdf, loadSignature } from '../../../../../../../../server/membership-certificate.ts';

export const prerender = false;

export const handleAdminCertificate = (request: Request, id: string, cid: string, deps: AdminDeps & { signature?: () => Promise<Uint8Array | null> } = {}) =>
  adminRoute(
    request,
    deps,
    async ({ store }) => {
      const cert = (await store.certificates(id)).find((c) => c.id === cid);
      if (!cert) return fail(404, 'This member has no such certificate.');
      const pdf = await certificatePdf(cert, await (deps.signature ?? (() => loadSignature(deps.log)))());
      return new Response(pdf as BodyInit, {
        status: 200,
        headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${certificateFilename(cert)}"`, 'cache-control': 'private, no-store' },
      });
    },
    'prepare the certificate',
  );

export const GET: APIRoute = ({ request, params }) => handleAdminCertificate(request, String(params.id ?? ''), String(params.cid ?? ''));
export const ALL: APIRoute = () => methodNotAllowed('GET');
