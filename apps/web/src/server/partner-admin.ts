/**
 * The board's side of partner records (/admin/partners, API under /api/membership/admin/partners,
 * behind the same ADMIN_PASSWORD session as the rest of the admin area): every sponsor, host and
 * partner the site names, with its two logo files and its hover colour
 * (docs/domains/partners/overview.md). The site is static, so every change queues a rebuild.
 */
import {
  DuplicatePartner,
  PARTNER_KINDS,
  SUPPORTER_ROLES,
  isTier,
  partnerIdFor,
  partnerLogoFile,
  postgresPartners,
  samePartnerName,
  type NewPartner,
  type PartnerKind,
  type PartnerLogo,
  type PartnerPatch,
  type PartnerStore,
  type PartnerWithLogos,
  type SupportedEvent,
} from '@zurichjs/sponsorship';
import { fail, text, type Env } from './http.ts';
import { membershipDb } from './membership-db.ts';
import { sponsorAdminRoute, type SponsorAdminCtx, type SponsorAdminDeps } from './sponsor-admin.ts';
import type { Parsed } from './sponsor-input.ts';
import { LOGO_BASE } from './sponsor-public.ts';
import { queueRebuild } from './sponsor-rebuild.ts';

export interface PartnerDeps extends SponsorAdminDeps {
  partners?: PartnerStore;
  /** Queues a rebuild of the site (tests pass their own). */
  rebuild?: (reason: string) => Promise<void>;
}

export const partnerStore = (env: Env): PartnerStore => postgresPartners(membershipDb(env));

export interface PartnerCtx extends SponsorAdminCtx {
  partners: PartnerStore;
  /** After a change the site shows. Never throws, never blocks the change. */
  changed: (reason: string) => Promise<void>;
}

export const partnerAdminRoute = (request: Request, deps: PartnerDeps, fn: (ctx: PartnerCtx) => Promise<Response>, what: string) =>
  sponsorAdminRoute(
    request,
    deps,
    (ctx) =>
      fn({
        ...ctx,
        partners: deps.partners ?? partnerStore(ctx.env),
        changed: async (reason) => {
          try {
            await (deps.rebuild ?? queueRebuild)(reason);
          } catch (err) {
            console.warn(`[partners] could not queue a rebuild (${reason}): ${(err as Error).message}`);
          }
        },
      }),
    what,
  );

const logoView = (l: PartnerLogo | undefined) => (l ? { ...l, src: `${LOGO_BASE.dev}/${partnerLogoFile(l)}` } : null);

/** A partner for the admin area: the record, and where its logo files can be seen. */
export const partnerView = (p: PartnerWithLogos) => ({ ...p, logos: { colour: logoView(p.logos.colour), mono: logoView(p.logos.mono) } });
export type PartnerView = ReturnType<typeof partnerView>;

const NO_KIND = 'Choose at least one.';
const no = (error: string, field: string) => ({ ok: false as const, error, field });

/** A typed website as a full address: "example.com" is https://example.com/. */
const webUrl = (v: string) => {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
    const url = u.toString();
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.') && url.length <= 500 ? url : null;
  } catch {
    return null;
  }
};

/** The partner that already has this name, if any. */
export const partnerNamed = async (partners: PartnerStore, name: string, exceptId?: string) =>
  (await partners.list()).find((p) => p.id !== exceptId && samePartnerName(p.name, name));

export const nameTaken = ({ id, name }: Pick<PartnerView, 'id' | 'name'>) => fail(409, `${name} is already a partner. Open it instead.`, { field: 'name', partner: { id, name } });

/** Adds a partner. An id that is taken by another company gets a number; the same company is never added twice. */
export async function addPartner(partners: PartnerStore, p: NewPartner) {
  for (let n = 1; ; n++) {
    const taken = await partnerNamed(partners, p.name);
    if (taken) return { taken };
    try {
      return { created: await partners.create({ ...p, id: n === 1 ? p.id : `${p.id.slice(0, 58)}-${n}` }) };
    } catch (cause) {
      if (!(cause instanceof DuplicatePartner) || n === 50) throw cause;
    }
  }
}

/** The fields of a partner that were sent, checked. Each failure names its field. */
export function parsePartner(body: Record<string, unknown>): Parsed<PartnerPatch> {
  const out: PartnerPatch = {};
  if ('name' in body) {
    const v = text(body.name, 200);
    if (!v) return no('Add the name, without < or >.', 'name');
    out.name = v;
  }
  if ('url' in body) {
    const v = text(body.url, 500);
    if (v === false) return no('Check the website, for example example.com.', 'url');
    const url = v ? webUrl(v) : null;
    if (v && !url) return no('Check the website, for example example.com.', 'url');
    out.url = url;
  }
  if ('kinds' in body) {
    if (!Array.isArray(body.kinds) || body.kinds.some((k) => !(PARTNER_KINDS as readonly unknown[]).includes(k))) return no(NO_KIND, 'kinds');
    if (body.kinds.length === 0) return no(NO_KIND, 'kinds');
    out.kinds = PARTNER_KINDS.filter((k) => (body.kinds as unknown[]).includes(k)) as PartnerKind[];
  }
  if ('tier' in body) {
    if (body.tier && !isTier(body.tier)) return no('Choose a tier, or none.', 'tier');
    out.tier = isTier(body.tier) ? body.tier : null;
  }
  for (const k of ['current', 'delisted', 'allowReferrer', 'logoKnockout'] as const) {
    if (!(k in body)) continue;
    if (typeof body[k] !== 'boolean') return no('Send yes or no.', k);
    out[k] = body[k];
  }
  // Hidden or current, never both.
  if (out.delisted && out.current) return no('Choose one: current supporter or hidden.', 'shown');
  if (out.delisted) out.current = false;
  for (const [k, max] of [
    ['description', 500],
    ['blurb', 2000],
  ] as const) {
    if (!(k in body)) continue;
    const v = text(body[k], max);
    if (v === false) return no(`Keep this under ${max} characters, without < or >.`, k);
    out[k] = v ?? null;
  }
  if ('logoBackground' in body) {
    const v = typeof body.logoBackground === 'string' ? body.logoBackground.trim().toLowerCase() : body.logoBackground;
    if (v && !(typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v))) return no('Give the colour as six hex digits, for example #635bff.', 'logoBackground');
    out.logoBackground = (v as string) || null;
  }
  if ('venueNames' in body) {
    const names = Array.isArray(body.venueNames) ? body.venueNames.map((v) => text(v, 100)) : null;
    if (!names || names.length > 20 || names.some((v) => !v)) return no('Give up to 20 names, each under 100 characters, without < or >.', 'venueNames');
    out.venueNames = [...new Set(names as string[])];
  }
  if ('supportedEvents' in body) {
    const list = Array.isArray(body.supportedEvents) ? body.supportedEvents : null;
    const ok = (s: unknown): s is SupportedEvent => {
      const { event, role } = (s ?? {}) as Record<string, unknown>;
      return typeof event === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/.test(event) && (SUPPORTER_ROLES as readonly unknown[]).includes(role);
    };
    if (!list || list.length > 200 || !list.every(ok)) return no('Choose a role for each meetup, or remove it.', 'supportedEvents');
    out.supportedEvents = [...new Map(list.map(({ event, role }) => [event, { event, role }])).values()];
  }
  return { ok: true, value: out };
}

/** A new partner: a name and what they do. Its id is made from the name. */
export function parseNewPartner(body: Record<string, unknown>): Parsed<NewPartner> {
  const parsed = parsePartner(body);
  if (!parsed.ok) return parsed;
  const p = parsed.value;
  if (!p.name) return no('Add the name.', 'name');
  if (!p.kinds) return no(NO_KIND, 'kinds');
  return {
    ok: true,
    value: {
      id: partnerIdFor(p.name) || 'partner',
      name: p.name,
      url: p.url ?? null,
      kinds: p.kinds,
      tier: p.tier ?? null,
      current: p.current ?? false,
      delisted: p.delisted ?? false,
      description: p.description ?? null,
      blurb: p.blurb ?? null,
      allowReferrer: p.allowReferrer ?? false,
      logoBackground: p.logoBackground ?? null,
      logoKnockout: p.logoKnockout ?? false,
      venueNames: p.venueNames ?? [],
      supportedEvents: p.supportedEvents ?? [],
    },
  };
}
