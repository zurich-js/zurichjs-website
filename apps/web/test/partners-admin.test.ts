/**
 * Partner records in the admin area and on the site: adding and editing them, their two logo
 * files and hover colour, linking a sponsorship to one, and what a build reads.
 */
import { applySponsorships } from '@zurichjs/content/sponsorships';
import { groupPartners } from '@zurichjs/events';
import { memoryPartners, memoryStore, type NewPartner, type NewSponsor, type PartnerStore, type SponsorStore, type Status } from '@zurichjs/sponsorship';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleAddPartner, handleAdminPartners } from '../src/pages/api/membership/admin/partners/index.ts';
import { handleAdminPartner, handleUpdatePartner } from '../src/pages/api/membership/admin/partners/[id]/index.ts';
import { handlePartnerLogoRemove, handlePartnerLogoUpload } from '../src/pages/api/membership/admin/partners/[id]/logos/[variant].ts';
import { handlePublishedMeetups } from '../src/pages/api/membership/admin/meetups.ts';
import { handleAddSponsor } from '../src/pages/api/membership/admin/sponsors/index.ts';
import { handleAdminSponsor, handleUpdateSponsor } from '../src/pages/api/membership/admin/sponsors/[id]/index.ts';
import { handlePartnerLogo } from '../src/pages/api/partner-logo/[file].ts';
import { logoMeta } from '../src/server/logo-meta.ts';
import { decidedBy, shownNow } from '../src/components/islands/partner-setup.ts';
import type { PartnerGroup, PartnerView } from '../src/server/partner-admin.ts';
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

  beforeEach(async () => {
    partners = memoryPartners({ now: () => NOW });
    // Nothing is added before the list is seeded.
    await partners.create(newPartner('Seeded'));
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
    expect((await body<{ partners: PartnerView[] }>(handleAdminPartners(get(), deps()))).partners.map((p) => p.id)).toEqual(['sae-institute-zurich', 'seeded']);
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
    let reads = 0;
    partners = { ...partners, list: async () => (await list()).filter((p) => p.id !== 'cloud' || reads++ > 1) };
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

  it('saves the hover colour in lowercase and refuses anything that is not a hex colour or kind', async () => {
    await add();
    const saved = await body<{ partner: PartnerView }>(handleUpdatePartner(post({ logoBackground: '#635BFF', current: true }), 'fin', deps()));
    expect(saved.partner).toMatchObject({ logoBackground: '#635bff', current: true, name: 'FIN' });
    for (const bad of [{ logoBackground: 'purple' }, { kinds: ['investor'] }, { tier: 'builder' }, { url: 'javascript:alert(1)' }, { current: 'yes' }])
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
      { slug: 'early', title: 'First', datetime: null, venue: null, location: 'Ginetta', ownHosts: true, ownSupporters: true },
    ];
    const fetchMeetups = (async () => Response.json({ result: rows })) as typeof fetch;
    expect((await body<{ meetups: unknown }>(handlePublishedMeetups(get(), { ...deps(), fetch: fetchMeetups }))).meetups).toEqual([
      { slug: 'dec-2026', title: 'December', date: '2026-12-10', location: 'novu AG', ownHosts: false, ownSupporters: false },
      { slug: 'early', title: 'First', date: null, location: 'Ginetta', ownHosts: true, ownSupporters: true },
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
    expect((await body<{ sponsor: { partnerId: string } }>(invite({ newPartner: true, another: true, contactEmail: 'd@acme.ch' }))).sponsor.partnerId).toBe('acme');
    expect((await body<{ sponsor: { partnerId: string } }>(invite({ newPartner: true, another: true, companyName: 'ACME AG', contactEmail: 'g@acme.ch' }))).sponsor.partnerId).toBe(
      'acme',
    );
    // A company that is a partner already never gets a second record, and nothing is saved.
    for (const companyName of ['FIN', 'Fin GmbH', 'fin.']) {
      expect(await body(invite({ newPartner: true, companyName, contactEmail: 'e@acme.ch' }))).toMatchObject({
        ok: false,
        field: 'partnerId',
        error: 'FIN is already a partner. Choose it from the list.',
      });
    }
    expect((await partners.list()).map((p) => p.id)).toEqual(['acme', 'fin', 'seeded']);
    expect(await store.contactByEmail('e@acme.ch')).toBeNull();
  });

  it('adds nothing before the list is seeded, and nothing withdrawn in code', async () => {
    expect((await add({ name: 'Ginetta' })).status).toBe(400);
    expect(await body(add({ name: 'DotJS' }))).toMatchObject({ field: 'name', error: 'ZurichJS stopped showing DotJS. Only a developer can bring them back.' });
    partners = memoryPartners();
    const early = await add();
    expect(early.status).toBe(409);
    expect((await body(early)).error).toBe('The partner list is not set up yet, so you cannot add a partner.');
    expect(await partners.list()).toEqual([]);
  });

  it('shows a partner withdrawn in code as hidden and locked, and never brings it back', async () => {
    await partners.create({ ...newPartner('Ginetta'), kinds: ['venue'], current: true });
    const { partner } = await body<{ partner: PartnerView }>(handleAdminPartner(get(), 'ginetta', deps()));
    expect(partner).toMatchObject({ locked: true, delisted: true });
    for (const change of [{ current: true }, { delisted: false }, { current: true, delisted: false }])
      expect(await body(handleUpdatePartner(post(change), 'ginetta', deps()))).toMatchObject({ field: 'shown' });
    expect((await handleUpdatePartner(post({ url: 'ginetta.net' }), 'ginetta', deps())).status).toBe(200);
    expect(await body(handleUpdatePartner(post({ name: 'Ginetta' }), 'seeded', deps()))).toMatchObject({ field: 'name' });
    expect((await body<{ partner: PartnerView }>(handleAdminPartner(get(), 'seeded', deps()))).partner.locked).toBe(false);
  });

  it('keeps both changes of two tabs, and refuses a save of what someone else changed since', async () => {
    await add({ current: true });
    const read = async () => (await body<{ partner: PartnerView }>(handleAdminPartner(get(), 'fin', deps()))).partner;
    const [one, two] = [await read(), await read()];
    expect((await handleUpdatePartner(post({ current: false, delisted: true, updatedAt: one.updatedAt }), 'fin', deps())).status).toBe(200);
    const stale = await handleUpdatePartner(post({ url: 'fin.example', updatedAt: two.updatedAt }), 'fin', deps());
    expect(stale.status).toBe(409);
    expect(await body(stale)).toMatchObject({ stale: true, error: 'Someone else changed this partner. Reload to see it.' });
    expect(await read()).toMatchObject({ delisted: true, url: 'https://trust-fin.ch/' });
    // A logo is not part of the form: uploading one makes no save stale.
    const fresh = await read();
    await handlePartnerLogoUpload(upload(svg(), 'fin.svg'), 'fin', 'colour', deps());
    expect((await handleUpdatePartner(post({ url: 'fin.example', updatedAt: fresh.updatedAt }), 'fin', deps())).status).toBe(200);
    expect(await read()).toMatchObject({ delisted: true, url: 'https://fin.example/', logos: { colour: { filename: 'fin.svg' } } });
  });

  it('says that a partner sent twice is the same one, unless it changed', async () => {
    expect((await add()).status).toBe(200);
    expect(await body(add())).toMatchObject({ same: true, partner: { id: 'fin', name: 'FIN' } });
    expect(await body(add({ current: true }))).not.toHaveProperty('same');
    await handleUpdatePartner(post({ description: 'Tax' }), 'fin', deps());
    expect(await body(add())).not.toHaveProperty('same');
    expect((await partners.list()).map((p) => p.id)).toEqual(['fin', 'seeded']);
    expect(rebuilds.filter((r) => r === 'partner added')).toHaveLength(1);
  });

  it('never takes a tier from the board, and keeps the one the seed wrote', async () => {
    for (const tier of ['builder', 'platinum', 1])
      expect(await body(add({ tier }))).toMatchObject({ field: 'tier', error: 'Their sponsorship sets the tier. Add it under Sponsors.' });
    expect(await partners.get('fin')).toBeNull();
    await partners.create({ ...newPartner('Stripe'), tier: 'builder', current: true });
    expect(await body(handleUpdatePartner(post({ tier: 'champion' }), 'stripe', deps()))).toMatchObject({ field: 'tier' });
    // An older form sends none; the stored tier stays, for a build that cannot read the sponsorships.
    expect((await handleUpdatePartner(post({ tier: null, url: 'stripe.com' }), 'stripe', deps())).status).toBe(200);
    expect(await partners.get('stripe')).toMatchObject({ tier: 'builder', current: true, url: 'https://stripe.com/' });
    const { groups } = await body<{ groups: PartnerGroup[] }>(handleAdminPartners(get(), deps()));
    expect(groups.find((g) => g.key === 'pastSponsors')!.members).toContainEqual({ id: 'stripe', name: 'Stripe', tier: null, current: false });
  });

  describe('an import whose paid time is over', () => {
    const meetup = (date: string) => ({ id: `m-${date}`, title: 'Meetup', date });
    const emails: string[] = [];
    const imported = (over: Record<string, unknown> = {}, at = NOW) =>
      handleAddSponsor(
        post({
          mode: 'import',
          companyName: 'Over AG',
          contactName: 'Ada',
          contactEmail: 'ada@over.ch',
          tier: 'friend',
          cycle: 'yearly',
          startedAt: '2025-11-01',
          paidUntil: '2026-11-23',
          newPartner: true,
          ...over,
        }),
        {
          ...deps(),
          now: at.getTime(),
          env: { ...env, RESEND_API_KEY: 're_test' },
          fetch: (async (url: string) => (emails.push(String(url)), Response.json({ id: 'e' }))) as never,
          slack: async () => undefined,
          meetups: async () => [meetup('2026-11-22'), meetup('2026-11-23'), meetup('2026-12-09')],
        } as never,
      );
    const past = (over: Record<string, unknown>) => handleAddPartner(post({ pastSponsor: true, ...over }), deps());
    beforeEach(() => void (emails.length = 0));

    it('is refused and saves nothing: no sponsorship, no partner, no email', async () => {
      // `paidUntil` is the first day not paid for: the last paid day was yesterday.
      const res = await imported();
      expect(res.status).toBe(400);
      expect(await body(res)).toMatchObject({ field: 'paidUntil', error: 'Their paid time is over.' });
      expect(await store.search({})).toEqual([]);
      expect((await partners.list()).map((p) => p.id)).toEqual(['seeded']);
      expect(emails).toEqual([]);
    });

    it('is not over on the last day they paid for', async () => {
      expect((await imported({ paidUntil: '2026-11-24' })).status).toBe(200);
      expect(emails.length).toBeGreaterThan(0);
    });

    it('is over after the last meetup, when it is one-time', async () => {
      const once = (days: string[]) => imported({ cycle: 'once', paidUntil: undefined, eventIds: days.map((d) => `m-${d}`) });
      expect(await body(once(['2026-11-22']))).toMatchObject({ field: 'eventIds', error: 'Their paid time is over.' });
      expect(await store.search({})).toEqual([]);
      expect((await once(['2026-11-22', '2026-11-23'])).status).toBe(200);
    });

    it('is still the retry of one that was saved while it ran', async () => {
      const first = await body<{ sponsor: { id: string } }>(imported({ paidUntil: '2026-11-24' }));
      const sent = emails.length;
      const again = await imported({ paidUntil: '2026-11-24' }, new Date('2026-11-24T10:00:00Z'));
      expect(again.status).toBe(409);
      expect(await body(again)).toMatchObject({ field: 'contactEmail', sponsorId: first.sponsor.id });
      expect(await store.search({})).toHaveLength(1);
      expect(emails).toHaveLength(sent);
    });

    it('does not stop an invitation', async () => {
      expect((await imported({ mode: 'invite', startedAt: undefined, paidUntil: undefined })).status).toBe(200);
    });

    it('becomes a past sponsor instead: a new partner, without a sponsorship or an email', async () => {
      const made = await body<{ partner: PartnerView }>(past({ name: 'Over AG' }));
      expect(made.partner).toMatchObject({ id: 'over-ag', name: 'Over AG', kinds: ['sponsor'], current: false, delisted: false, tier: null });
      expect(await store.search({})).toEqual([]);
      expect(emails).toEqual([]);
      expect(rebuilds).toEqual(['partner added']);
      const { groups } = await body<{ groups: PartnerGroup[] }>(handleAdminPartners(get(), deps()));
      expect(groups.find((g) => g.key === 'pastSponsors')!.members.map((m) => m.id)).toContain('over-ag');
      // Again, after a lost answer or under another spelling: the same partner, unchanged.
      expect((await body<{ partner: PartnerView }>(past({ name: 'over' }))).partner).toEqual(made.partner);
      expect(rebuilds).toHaveLength(1);
    });

    it('opens the partner that is there: Sponsor is added, other roles stay as they are', async () => {
      await partners.create({ ...newPartner('Host'), kinds: ['venue'], current: true });
      expect((await body<{ partner: PartnerView }>(past({ name: 'Other words', partnerId: 'host' }))).partner).toMatchObject({
        id: 'host',
        kinds: ['sponsor', 'venue'],
        current: true,
      });
      await partners.create({ ...newPartner('Stripe'), tier: 'builder', current: true });
      expect((await body<{ partner: PartnerView }>(past({ name: 'Stripe' }))).partner).toMatchObject({ kinds: ['sponsor'], current: false });
      await partners.create({ ...newPartner('Invited'), kinds: [] });
      expect((await body<{ partner: PartnerView }>(past({ name: 'Invited' }))).partner).toMatchObject({ kinds: ['sponsor'], current: false });
      const { update } = partners;
      await partners.create({ ...newPartner('Busy'), kinds: ['food'] });
      partners = { ...partners, update: async (id, patch, seen) => (await update(id, { url: 'https://busy.ch/' }), update(id, patch, seen)) };
      expect((await past({ name: 'Busy' })).status).toBe(409);
      expect((await partners.get('busy'))!.kinds).toEqual(['food']);
      await partners.create({ ...newPartner('Gone'), kinds: ['venue'], delisted: true });
      expect((await body<{ partner: PartnerView }>(past({ name: 'Gone' }))).partner).toMatchObject({ kinds: ['venue'], delisted: true });
    });

    it('is refused without a name, for a partner that is not there, before the list is seeded, and when withdrawn in code', async () => {
      expect(await body(past({}))).toMatchObject({ field: 'name' });
      expect(await body(past({ name: 'Over AG', partnerId: 'nobody' }))).toMatchObject({ field: 'partnerId' });
      expect(await body(past({ name: 'DotJS' }))).toMatchObject({ field: 'name' });
      expect((await partners.list()).map((p) => p.id)).toEqual(['seeded']);
      partners = memoryPartners();
      expect((await past({ name: 'Over AG' })).status).toBe(409);
      expect(await partners.list()).toEqual([]);
    });
  });

  it('reads which sponsorships ran in one store call', async () => {
    for (const n of [1, 2, 3]) {
      const { sponsor: s } = await store.create(sponsor, { email: `${n}@x.ch`, name: 'A', role: 'primary' }, BOARD, { partnerId: 'seeded' });
      if (n > 1) await store.transition(s.id, { to: 'active', actor: BOARD });
      await store.transition(s.id, { to: 'ended', reason: n > 1 ? 'terminated' : 'withdrawn', actor: BOARD });
    }
    let calls = 0;
    const { events, everRan } = store;
    store = { ...store, events: (id) => (calls++, events(id)), everRan: (ids) => (calls++, everRan(ids)) };
    const { sponsorships } = await body<{ sponsorships: { ran: boolean }[] }>(handleAdminPartner(get(), 'seeded', deps()));
    expect(sponsorships.map((s) => s.ran).sort()).toEqual([false, true, true]);
    expect(calls).toBe(1);
  });

  it('clears a tier left over without Sponsor', async () => {
    await partners.create({ ...newPartner('Left'), kinds: ['sponsor', 'venue'], tier: 'builder' });
    await handleUpdatePartner(post({ kinds: ['venue'] }), 'left', deps());
    expect((await partners.get('left'))!.tier).toBeNull();
  });

  it('never replaces a logo with a sponsor’s file unless it is named', async () => {
    await add();
    const { sponsor: s } = await store.create(sponsor, { email: 'ada@trust-fin.ch', name: 'Ada', role: 'primary' }, BOARD);
    blobs.set('k', svg('0 0 50 50').buffer as ArrayBuffer);
    const logo = await store.addLogo(s.id, { blobKey: 'k', contentType: 'image/svg+xml', bytes: 90, filename: 'new.svg', uploadedBy: 'board' }, BOARD);
    const send = (replaces?: string) => handlePartnerLogoUpload(post({ sponsorId: s.id, logoId: logo.id, replaces }), 'fin', 'colour', deps());
    await handlePartnerLogoUpload(upload(svg(), 'own.svg'), 'fin', 'colour', deps());
    const own = (await partners.get('fin'))!.logos.colour!;
    expect((await send()).status).toBe(409);
    expect((await send('another')).status).toBe(409);
    expect((await partners.get('fin'))!.logos.colour!.filename).toBe('own.svg');
    expect((await send(own.id)).status).toBe(200);
    expect((await partners.get('fin'))!.logos.colour!.filename).toBe('new.svg');
  });

  it('takes a website the same way in Sponsors and Partners', async () => {
    await add();
    const { sponsor: s } = await store.create(sponsor, { email: 'ada@trust-fin.ch', name: 'Ada', role: 'primary' }, BOARD);
    for (const typed of ['trust-fin.ch', 'https://trust-fin.ch', 'trust-fin.ch/zurich', 'trust-fin.ch:8080']) {
      expect((await handleUpdateSponsor(post({ website: typed }), s.id, deps())).status).toBe(200);
      expect((await handleUpdatePartner(post({ url: typed }), 'fin', deps())).status).toBe(200);
      expect((await store.get(s.id))!.website).toBe((await partners.get('fin'))!.url);
    }
    for (const typed of ['fin', 'mailto:a@fin.ch', 'ftp://fin.ch', 'data:text/html,x']) {
      expect(await body(handleUpdateSponsor(post({ website: typed }), s.id, deps()))).toMatchObject({ field: 'website', error: 'Check the website, for example example.com.' });
      expect(await body(handleUpdatePartner(post({ url: typed }), 'fin', deps()))).toMatchObject({ field: 'url', error: 'Check the website, for example example.com.' });
    }
  });

  it('adds a second sponsorship of a partner only on purpose', async () => {
    await add();
    const invite = (over: Record<string, unknown>) =>
      handleAddSponsor(post({ companyName: 'FIN', contactName: 'Ada', contactEmail: 'ada@fin.ch', tier: 'friend', cycle: 'yearly', sendEmail: false, partnerId: 'fin', ...over }), {
        ...deps(),
        slack: async () => undefined,
      } as never);
    const first = (await body<{ sponsor: { id: string } }>(invite({}))).sponsor.id;
    expect((await body<{ open: Record<string, unknown> }>(handleAdminPartners(get(), deps()))).open).toEqual({ fin: { id: first, companyName: 'FIN', status: 'pending' } });
    const second = { contactEmail: 'b@fin.ch' };
    const refused = await invite(second);
    expect(refused.status).toBe(409);
    expect(await body(refused)).toMatchObject({ field: 'partnerId', sponsorId: first, error: 'FIN already has a sponsorship.' });
    await store.transition(first, { from: 'pending', to: 'active', actor: BOARD });
    expect((await invite(second)).status).toBe(409);
    expect(await store.contactByEmail('b@fin.ch')).toBeNull();
    expect((await invite({ ...second, another: true })).status).toBe(200);
    for (const s of await store.search({})) await store.transition(s.id, { to: 'ended', reason: 'terminated', actor: BOARD });
    expect((await invite({ contactEmail: 'c@fin.ch' })).status).toBe(200);
  });

  it('refuses an import that starts in the future', async () => {
    const imported = (startedAt: string) =>
      handleAddSponsor(
        post({
          mode: 'import',
          companyName: 'Later',
          contactName: 'Ada',
          contactEmail: 'ada@later.ch',
          tier: 'friend',
          cycle: 'yearly',
          sendEmail: false,
          startedAt,
          paidUntil: '2027-12-01',
        }),
        { ...deps(), slack: async () => undefined } as never,
      );
    expect(await body(imported('2026-11-24'))).toMatchObject({ field: 'startedAt', error: 'The start is in the future.' });
    expect(await store.search({})).toEqual([]);
    expect((await imported('2026-11-23')).status).toBe(200);
  });

  it('lists every partner where the site does, with the sponsorships applied', async () => {
    const KINDS = [[], ['sponsor'], ['venue'], ['food'], ['community'], ['conference'], ['supporting'], ['sponsor', 'venue'], ['community', 'conference']] as const;
    const STATUS = [null, 'pending', 'withdrawn', 'active', 'ending', 'ended'] as const;
    for (const [i, kinds] of KINDS.entries())
      for (const status of STATUS)
        for (const current of [true, false])
          for (const delisted of [true, false]) {
            const id = `p-${i}-${status}-${current}-${delisted}`.toLowerCase();
            await partners.create({ ...newPartner(id), kinds: [...kinds], current, delisted, tier: current && i === 1 ? 'builder' : null });
            if (!status) continue;
            const { sponsor: s } = await store.create(sponsor, { email: `${id}@x.ch`, name: 'A', role: 'primary' }, BOARD, { partnerId: id });
            if (status === 'pending') continue;
            if (status !== 'withdrawn') await store.transition(s.id, { to: 'active', actor: BOARD });
            if (status === 'ending') await store.transition(s.id, { to: 'ending', actor: BOARD, endsAt: '2027-01-01' });
            if (status === 'ended' || status === 'withdrawn') await store.transition(s.id, { to: 'ended', reason: status === 'ended' ? 'terminated' : 'withdrawn', actor: BOARD });
          }
    const unlinked = await store.create({ ...sponsor, companyName: 'Solo' }, { email: 'solo@x.ch', name: 'S', role: 'primary' }, BOARD);
    await store.transition(unlinked.sponsor.id, { to: 'active', actor: BOARD });

    const { groups } = await body<{ groups: PartnerGroup[] }>(handleAdminPartners(get(), deps()));
    const ids = (key: string) => groups.find((g) => g.key === key)!.members.map((m) => m.id);
    const rows = (await store.search({ limit: 5000 })).filter(
      (s) => ['active', 'past_due', 'ending'].includes(s.status) || (s.status === 'ended' && s.endedReason !== 'withdrawn'),
    );
    const { sponsorsByTier: _tiers, ...site } = groupPartners(
      applySponsorships(
        (await partners.list()).map((p) => sitePartner(p, '/l')),
        rows,
        [],
        { decide: true },
      ).partners,
    );
    for (const [key, list] of Object.entries(site)) expect(ids(key), key).toEqual(list.map((p) => p.id));
    const listed = new Set(
      Object.values(site)
        .flat()
        .map((p) => p.id),
    );
    const all = await partners.list();
    expect(ids('hidden').sort()).toEqual(
      all
        .filter((p) => p.delisted)
        .map((p) => p.id)
        .sort(),
    );
    expect(ids('notSetUp').sort()).toEqual(
      all
        .filter((p) => !p.delisted && !listed.has(p.id))
        .map((p) => p.id)
        .sort(),
    );
    expect(ids('notSetUp').every((id) => id.startsWith('p-0-'))).toBe(true);
    expect(groups.find((g) => g.key === 'currentSponsors')!.members.find((m) => m.name === 'Solo')).toMatchObject({ sponsorId: unlinked.sponsor.id });

    // One partner's page says the same as its group.
    for (const p of all) {
      const d = await body<{ partner: PartnerView; sponsorships: { status: Status; ran: boolean }[] }>(handleAdminPartner(get(), p.id, deps()));
      const shown = shownNow(d.partner, decidedBy(d.partner.kinds, d.sponsorships));
      const at = groups.filter((g) => g.members.some((m) => m.id === p.id)).map((g) => g.key);
      const current = groups.flatMap((g) => g.members).find((m) => m.id === p.id)!.current;
      expect([p.id, shown]).toEqual([p.id, at.includes('hidden') ? 'hidden' : at.includes('notSetUp') ? null : current ? 'current' : 'past']);
    }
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
