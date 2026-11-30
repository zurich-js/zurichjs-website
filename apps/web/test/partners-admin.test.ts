/**
 * Partner records in the admin area and on the site: adding and editing them, their two logo
 * files and hover colour, linking a sponsorship to one, and what a build reads.
 */
import { memoryPartners, memoryStore, type NewPartner, type NewSponsor, type PartnerStore, type SponsorStore } from '@zurichjs/sponsorship';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleAddPartner, handleAdminPartners } from '../src/pages/api/membership/admin/partners/index.ts';
import { handleAdminPartner, handleUpdatePartner } from '../src/pages/api/membership/admin/partners/[id]/index.ts';
import { handlePartnerLogoRemove, handlePartnerLogoUpload } from '../src/pages/api/membership/admin/partners/[id]/logos/[variant].ts';
import { handlePublishedMeetups } from '../src/pages/api/membership/admin/meetups.ts';
import { handleAddSponsor } from '../src/pages/api/membership/admin/sponsors/index.ts';
import { handleAdminSponsor, handleUpdateSponsor } from '../src/pages/api/membership/admin/sponsors/[id]/index.ts';
import { handlePartnerLogo } from '../src/pages/api/partner-logo/[file].ts';
import { logoMeta } from '../src/server/logo-meta.ts';
import type { PartnerView } from '../src/server/partner-admin.ts';
import type { LogoStore } from '../src/server/sponsor-logo.ts';
import { sitePartner } from '../src/server/sponsor-public.ts';

const ADMIN = 'admin-password-for-tests';
const env = { ADMIN_PASSWORD: ADMIN, BETTER_AUTH_URL: 'https://zurichjs.com' };
const NOW = new Date('2026-11-23T10:00:00Z');
const BOARD = { kind: 'board', id: 'admin' } as const;
const headers = { authorization: `Bearer ${ADMIN}`, origin: 'https://zurichjs.com' };
const get = (path = '/x') => new Request(`https://zurichjs.com${path}`, { headers });
const post = (body: unknown) => new Request('https://zurichjs.com/x', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const upload = (bytes: Uint8Array, name: string) => {
  const form = new FormData();
  form.set('file', new File([bytes as Uint8Array<ArrayBuffer>], name));
  return new Request('https://zurichjs.com/x', { method: 'POST', headers, body: form });
};
const svg = (viewBox = '0 0 300 100') => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path d="M0 0h10v10z"/></svg>`);
/** The first bytes of a PNG: signature, then IHDR with this size and colour type. */
const png = (w: number, h: number, colourType: number) => {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  b[24] = 8;
  b[25] = colourType;
  return b;
};
const sponsor: NewSponsor = {
  companyName: 'Trust FIN GmbH',
  legalName: null,
  billingAddress: null,
  vatId: null,
  website: null,
  tier: 'supporter',
  cycle: 'yearly',
  paymentMode: 'manual',
  status: 'pending',
  source: 'imported',
  startedAt: '2026-01-01',
  paidUntil: '2027-01-01',
  pricePerMeetup: null,
  notes: null,
};

describe('partner records', () => {
  let partners: PartnerStore;
  let store: SponsorStore;
  let rebuilds: string[];
  let blobs: Map<string, ArrayBuffer>;
  const deps = () => {
    const logos: LogoStore = { set: async (k, d) => void blobs.set(k, d), get: async (k) => blobs.get(k) ?? null };
    return { env, store, partners, logos, now: NOW.getTime(), rebuild: async (reason: string) => void rebuilds.push(reason) };
  };
  const body = async <T>(res: Response | Promise<Response>) => (await (await res).json()) as T & { error?: string; field?: string };
  const newPartner = (name: string): NewPartner => ({
    id: name.toLowerCase(),
    name,
    url: null,
    kinds: ['sponsor'],
    tier: null,
    current: false,
    delisted: false,
    description: null,
    blurb: null,
    allowReferrer: false,
    logoBackground: null,
    logoKnockout: false,
    venueNames: [],
    supportedEvents: [],
  });
  const add = (over: Record<string, unknown> = {}) => handleAddPartner(post({ name: 'FIN', url: 'https://trust-fin.ch/', kinds: ['sponsor'], ...over }), deps());

  beforeEach(() => {
    partners = memoryPartners({ now: () => NOW });
    store = memoryStore({ now: () => NOW });
    rebuilds = [];
    blobs = new Map();
  });

  it('needs the admin session', async () => {
    const res = await handleAdminPartners(new Request('https://zurichjs.com/x'), deps());
    expect(res.status).toBe(401);
  });

  it('adds a partner with an id made from its name, refuses a second one, and queues a rebuild', async () => {
    const res = await add({ name: 'SAE Institute Zürich', kinds: ['venue'], current: true });
    expect(res.status).toBe(200);
    expect((await body<{ partner: PartnerView }>(res)).partner).toMatchObject({ id: 'sae-institute-zurich', kinds: ['venue'], current: true, logos: { colour: null, mono: null } });
    expect(rebuilds).toEqual(['partner added']);
    const again = await add({ name: 'SAE Institute Zürich' });
    expect(again.status).toBe(409);
    expect(await body(again)).toMatchObject({ field: 'name', partner: { id: 'sae-institute-zurich', name: 'SAE Institute Zürich' } });
    for (const name of ['sae institute zurich', 'SAE-Institute Zürich AG', 'SAE Institute Zürich GmbH', 'SAE Institute Zürich S.A.'])
      expect((await add({ name })).status).toBe(409);
    expect((await add({ name: '' })).status).toBe(400);
    expect((await body<{ partners: PartnerView[] }>(handleAdminPartners(get(), deps()))).partners.map((p) => p.id)).toEqual(['sae-institute-zurich']);
  });

  it('makes the id itself: one that another company has gets a number, and the same company is never added twice', async () => {
    const id = async (over: Record<string, unknown>) => (await body<{ partner: PartnerView }>(add(over))).partner.id;
    expect(await id({ name: 'Acme', id: 'chosen' })).toBe('acme');
    await handleUpdatePartner(post({ name: 'Bolt' }), 'acme', deps());
    expect(await id({ name: 'Acme' })).toBe('acme-2');
    expect(await id({ name: '日本' })).toBe('partner');
    // Two people add the same company at once: the first look at the list does not have it yet.
    await add({ name: 'Cloud' });
    const { list } = partners;
    let stale = true;
    partners = { ...partners, list: async () => (stale ? ((stale = false), []) : list()) };
    expect(await body(add({ name: 'Cloud' }))).toMatchObject({ field: 'name', partner: { id: 'cloud' } });
  });

  it('refuses a name another partner has, but never an unchanged one', async () => {
    await add();
    await add({ name: 'Bolt' });
    expect(await body(handleUpdatePartner(post({ name: 'F.I.N. AG' }), 'bolt', deps()))).toMatchObject({ field: 'name', partner: { id: 'fin' } });
    expect((await handleUpdatePartner(post({ name: 'Bolt AG' }), 'bolt', deps())).status).toBe(200);
    await partners.create({ ...newPartner('FIN'), id: 'fin-old' });
    expect((await handleUpdatePartner(post({ name: 'FIN', url: 'fin.ch' }), 'fin', deps())).status).toBe(200);
  });

  it('needs at least one kind, and never both current and hidden', async () => {
    expect(await body(add({ kinds: [] }))).toMatchObject({ field: 'kinds' });
    expect(await body(add({ kinds: undefined }))).toMatchObject({ field: 'kinds' });
    expect(await body(add({ current: true, delisted: true }))).toMatchObject({ field: 'shown' });
    await add({ current: true });
    expect(await body(handleUpdatePartner(post({ kinds: [] }), 'fin', deps()))).toMatchObject({ field: 'kinds' });
    const hidden = await body<{ partner: PartnerView }>(handleUpdatePartner(post({ delisted: true }), 'fin', deps()));
    expect(hidden.partner).toMatchObject({ delisted: true, current: false });
    expect(await body(handleUpdatePartner(post({ current: true }), 'fin', deps()))).toMatchObject({ field: 'shown' });
    const back = await body<{ partner: PartnerView }>(handleUpdatePartner(post({ current: true, delisted: false }), 'fin', deps()));
    expect(back.partner).toMatchObject({ delisted: false, current: true });
    // A record an invitation made has no kind until the board chooses one; its other details can be saved.
    await partners.create({ ...newPartner('Invited'), kinds: [] });
    expect((await handleUpdatePartner(post({ url: 'invited.ch' }), 'invited', deps())).status).toBe(200);
  });

  it('takes a website without https://', async () => {
    await add({ url: 'trust-fin.ch' });
    expect((await partners.get('fin'))!.url).toBe('https://trust-fin.ch/');
    for (const url of ['fin', 'mailto:a@fin.ch', 'data:text/html,x']) expect(await body(handleUpdatePartner(post({ url }), 'fin', deps()))).toMatchObject({ field: 'url' });
  });

  it('saves the hover colour in lowercase and refuses anything that is not a hex colour, kind or tier', async () => {
    await add();
    const saved = await body<{ partner: PartnerView }>(handleUpdatePartner(post({ logoBackground: '#635BFF', tier: 'builder', current: true }), 'fin', deps()));
    expect(saved.partner).toMatchObject({ logoBackground: '#635bff', tier: 'builder', current: true, name: 'FIN' });
    for (const bad of [{ logoBackground: 'purple' }, { kinds: ['investor'] }, { tier: 'platinum' }, { url: 'javascript:alert(1)' }, { current: 'yes' }])
      expect((await handleUpdatePartner(post(bad), 'fin', deps())).status).toBe(400);
    expect((await body<{ partner: PartnerView }>(handleUpdatePartner(post({ logoBackground: '' }), 'fin', deps()))).partner.logoBackground).toBeNull();
    expect((await handleUpdatePartner(post({ name: 'x' }), 'nobody', deps())).status).toBe(404);
  });

  it('takes a colour and a one-colour logo, serves them, and replaces or removes them', async () => {
    await add();
    const first = await body<{ partner: PartnerView }>(handlePartnerLogoUpload(upload(svg(), 'fin.svg'), 'fin', 'colour', deps()));
    expect(first.partner.logos.colour).toMatchObject({ filename: 'fin.svg', contentType: 'image/svg+xml', ratio: 3, opaque: false });
    const file = first.partner.logos.colour!.src.split('/').pop()!;
    expect(first.partner.logos.colour!.src).toBe(`/api/partner-logo/${file}`);

    const served = await handlePartnerLogo(file, deps());
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/svg+xml');
    expect(served.headers.get('content-security-policy')).toContain('sandbox');
    expect(served.headers.get('cache-control')).toContain('immutable');
    expect((await handlePartnerLogo(file.replace('.svg', '.png'), deps())).status).toBe(404);

    await handlePartnerLogoUpload(upload(png(400, 100, 2), 'fin-black.png'), 'fin', 'mono', deps());
    const replaced = await body<{ partner: PartnerView }>(handlePartnerLogoUpload(upload(png(200, 100, 6), 'fin-2.png'), 'fin', 'colour', deps()));
    expect(replaced.partner.logos).toMatchObject({ colour: { filename: 'fin-2.png', ratio: 2, opaque: false }, mono: { filename: 'fin-black.png', ratio: 4, opaque: true } });
    // The old file's address is gone with it.
    expect((await handlePartnerLogo(file, deps())).status).toBe(404);

    const script = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const refused = await handlePartnerLogoUpload(upload(script, 'bad.svg'), 'fin', 'colour', deps());
    expect(refused.status).toBe(400);
    expect((await handlePartnerLogoUpload(upload(svg(), 'x.svg'), 'fin', 'hover', deps())).status).toBe(404);

    const removed = await body<{ partner: PartnerView }>(handlePartnerLogoRemove(new Request('https://zurichjs.com/x', { method: 'DELETE', headers }), 'fin', 'mono', deps()));
    expect(removed.partner.logos.mono).toBeNull();
    expect(rebuilds.filter((r) => r.includes('logo'))).toHaveLength(4);
  });

  it('links a sponsorship only to a record that exists, and puts a logo the sponsor uploaded on the site', async () => {
    await add();
    const { sponsor: s } = await store.create(sponsor, { email: 'ada@trust-fin.ch', name: 'Ada', role: 'primary' }, BOARD);
    await store.transition(s.id, { from: 'pending', to: 'active', actor: BOARD });

    // Running and not linked: the board is told, because the site lists them by name only.
    expect((await body<{ attention: string[] }>(handleAdminSponsor(get(), s.id, deps()))).attention).toContain('no_partner');
    const typo = await handleUpdateSponsor(post({ partnerId: 'finn' }), s.id, deps());
    expect(typo.status).toBe(400);
    expect((await body(typo)).field).toBe('partnerId');
    expect((await handleUpdateSponsor(post({ partnerId: 'fin' }), s.id, deps())).status).toBe(200);
    expect((await body<{ attention: string[] }>(handleAdminSponsor(get(), s.id, deps()))).attention).not.toContain('no_partner');
    // Saving other details with the link unchanged never checks it again.
    expect((await handleUpdateSponsor(post({ partnerId: 'fin', notes: 'Met at the conference' }), s.id, deps())).status).toBe(200);
    expect((await body<{ sponsorships: { companyName: string }[] }>(handleAdminPartner(get(), 'fin', deps()))).sponsorships).toMatchObject([{ companyName: 'Trust FIN GmbH' }]);

    blobs.set(`logos/${s.id}/1.svg`, svg('0 0 50 50').buffer as ArrayBuffer);
    const logo = await store.addLogo(
      s.id,
      { blobKey: `logos/${s.id}/1.svg`, contentType: 'image/svg+xml', bytes: 90, filename: 'fin (1).svg', uploadedBy: 'ada@trust-fin.ch' },
      BOARD,
    );
    const used = await body<{ partner: PartnerView }>(handlePartnerLogoUpload(post({ sponsorId: s.id, logoId: logo.id }), 'fin', 'colour', deps()));
    expect(used.partner.logos.colour).toMatchObject({ filename: 'fin (1).svg', ratio: 1 });
    // Never another sponsor's file.
    expect((await handlePartnerLogoUpload(post({ sponsorId: 'someone-else', logoId: logo.id }), 'fin', 'colour', deps())).status).toBe(404);
    expect((await handleUpdateSponsor(post({ partnerId: null }), s.id, deps())).status).toBe(200);
  });

  it('keeps venue names and supported meetups, and refuses malformed ones', async () => {
    await add({ kinds: ['venue'] });
    const set = { venueNames: ['FIN Tower'], supportedEvents: [{ event: 'sep-2026', role: 'sponsor' }] };
    expect((await body<{ partner: PartnerView }>(handleUpdatePartner(post(set), 'fin', deps()))).partner).toMatchObject(set);
    expect(sitePartner((await partners.get('fin'))!, '/l')).toMatchObject(set);
    for (const bad of [
      { venueNames: 'FIN' },
      { venueNames: [''] },
      { supportedEvents: [{ event: 'sep-2026' }] },
      { supportedEvents: [{ event: 'A B', role: 'venue' }] },
      { supportedEvents: [null] },
    ])
      expect((await handleUpdatePartner(post(bad), 'fin', deps())).status).toBe(400);
  });

  it('gives the form every published meetup, and one role per meetup', async () => {
    const rows = [
      { slug: 'dec-2026', title: 'December', datetime: '2026-12-09T23:30:00Z', venue: 'novu AG', location: 'Zurich' },
      { slug: 'early', title: 'First', datetime: null, venue: null, location: 'Ginetta' },
    ];
    const fetchMeetups = (async () => Response.json({ result: rows })) as typeof fetch;
    expect((await body<{ meetups: unknown }>(handlePublishedMeetups(get(), { ...deps(), fetch: fetchMeetups }))).meetups).toEqual([
      { slug: 'dec-2026', title: 'December', date: '2026-12-10', location: 'novu AG' },
      { slug: 'early', title: 'First', date: null, location: 'Ginetta' },
    ]);
    expect((await handlePublishedMeetups(new Request('https://zurichjs.com/x'), deps())).status).toBe(401);
    await add();
    const none = await body(handleUpdatePartner(post({ supportedEvents: [{ event: 'dec-2026', role: '' }] }), 'fin', deps()));
    expect(none).toMatchObject({ field: 'supportedEvents', error: 'Choose a role for each meetup, or remove it.' });
    const twice = [
      { event: 'dec-2026', role: 'venue' },
      { event: 'dec-2026', role: 'food' },
    ];
    expect((await body<{ partner: PartnerView }>(handleUpdatePartner(post({ supportedEvents: twice }), 'fin', deps()))).partner.supportedEvents).toEqual([twice[1]]);
  });

  it('links or makes the partner record when a sponsor is invited', async () => {
    await add();
    const invite = (over: Record<string, unknown>) =>
      handleAddSponsor(post({ companyName: 'Acme', contactName: 'Ada', contactEmail: 'ada@acme.ch', tier: 'friend', cycle: 'yearly', sendEmail: false, ...over }), {
        ...deps(),
        slack: async () => undefined,
      } as never);
    expect((await body<{ sponsor: { partnerId: string } }>(invite({ partnerId: 'fin' }))).sponsor.partnerId).toBe('fin');
    expect(await body(invite({ partnerId: 'nobody', contactEmail: 'b@acme.ch' }))).toMatchObject({ ok: false, field: 'partnerId' });

    const made = await body<{ sponsor: { partnerId: string } }>(invite({ newPartner: true, contactEmail: 'c@acme.ch' }));
    expect(made.sponsor.partnerId).toBe('acme');
    const unseeded = { ...deps(), partners: memoryPartners(), slack: async () => undefined } as never;
    const early = { companyName: 'FIN', contactName: 'F', contactEmail: 'f@acme.ch', tier: 'friend', cycle: 'yearly', sendEmail: false, newPartner: true };
    expect(await body(handleAddSponsor(post(early), unseeded))).toMatchObject({ ok: false, field: 'partnerId' });
    expect(await partners.get('acme')).toMatchObject({ name: 'Acme', kinds: [], current: false });
    // Trying again after a failure uses the record made the first time; another company's id is refused.
    expect((await body<{ sponsor: { partnerId: string } }>(invite({ newPartner: true, contactEmail: 'd@acme.ch' }))).sponsor.partnerId).toBe('acme');
    expect((await body<{ sponsor: { partnerId: string } }>(invite({ newPartner: true, companyName: 'ACME AG', contactEmail: 'g@acme.ch' }))).sponsor.partnerId).toBe('acme');
    // A company that is a partner already never gets a second record, and nothing is saved.
    for (const companyName of ['FIN', 'Fin GmbH', 'fin.']) {
      expect(await body(invite({ newPartner: true, companyName, contactEmail: 'e@acme.ch' }))).toMatchObject({
        ok: false,
        field: 'partnerId',
        error: 'FIN is already a partner. Choose it from the list.',
      });
    }
    expect((await partners.list()).map((p) => p.id)).toEqual(['acme', 'fin']);
    expect(await store.contactByEmail('e@acme.ch')).toBeNull();
  });

  it('gives the site a partner with the addresses of its logo files', async () => {
    await add({ logoBackground: '#000000', description: 'Tax advice' });
    await handlePartnerLogoUpload(upload(svg(), 'fin.svg'), 'fin', 'colour', deps());
    await handlePartnerLogoUpload(upload(svg(), 'fin-black.svg'), 'fin', 'mono', deps());
    const p = (await partners.get('fin'))!;
    expect(sitePartner(p, '/partner-logos')).toMatchObject({
      id: 'fin',
      name: 'FIN',
      url: 'https://trust-fin.ch/',
      logo: `/partner-logos/${p.logos.colour!.id}.svg`,
      logoBlack: `/partner-logos/${p.logos.mono!.id}.svg`,
      logoBackground: '#000000',
      logoRatio: 3,
      kinds: ['sponsor'],
      current: false,
      description: 'Tax advice',
    });
    expect(sitePartner({ ...p, logos: {} }, '/partner-logos').logo).toBeUndefined();
  });
});

describe('logoMeta', () => {
  it('reads the ratio and the transparency of a PNG', () => {
    expect(logoMeta(png(300, 100, 6), 'image/png')).toEqual({ ratio: 3, opaque: false });
    expect(logoMeta(png(100, 200, 2), 'image/png')).toEqual({ ratio: 0.5, opaque: true });
  });

  it('reads a WebP, lossy, lossless and extended', () => {
    const riff = (format: string) => {
      const b = new Uint8Array(40);
      b.set(new TextEncoder().encode('RIFF'), 0);
      b.set(new TextEncoder().encode('WEBP'), 8);
      b.set(new TextEncoder().encode(format), 12);
      return b;
    };
    const lossy = riff('VP8 ');
    new DataView(lossy.buffer).setUint16(26, 240, true);
    new DataView(lossy.buffer).setUint16(28, 80, true);
    expect(logoMeta(lossy, 'image/webp')).toEqual({ ratio: 3, opaque: true });
    const lossless = riff('VP8L');
    new DataView(lossless.buffer).setUint32(21, (240 - 1) | ((120 - 1) << 14) | (1 << 28), true);
    expect(logoMeta(lossless, 'image/webp')).toEqual({ ratio: 2, opaque: false });
    const extended = riff('VP8X');
    extended[20] = 0x10;
    extended.set([99, 0, 0, 49, 0, 0], 24);
    expect(logoMeta(extended, 'image/webp')).toEqual({ ratio: 2, opaque: false });
  });

  it('reads an SVG from its viewBox or its size, and answers nothing for what it cannot read', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(logoMeta(enc('<svg viewBox="0 0 271.2 100"></svg>'), 'image/svg+xml')).toEqual({ ratio: 2.712, opaque: false });
    expect(logoMeta(enc('<svg width="200px" height="50"></svg>'), 'image/svg+xml')).toEqual({ ratio: 4, opaque: false });
    expect(logoMeta(enc('<svg></svg>'), 'image/svg+xml')).toEqual({ ratio: null, opaque: false });
    expect(logoMeta(new Uint8Array(4), 'image/png')).toEqual({ ratio: null, opaque: false });
  });
});
