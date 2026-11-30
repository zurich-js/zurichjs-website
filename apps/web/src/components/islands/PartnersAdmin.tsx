/**
 * The admin area's Partners section (/admin/partners), inside MembershipAdmin's sign-in and
 * sub-navigation: every sponsor, host and partner the site names, current and past
 * (docs/domains/partners/overview.md). Three views, each with its own address:
 *   /admin/partners             the list, grouped the way the site shows them
 *   /admin/partners?id=<id>     one partner: what is left to set up, its logo files, its hover colour, its details
 *   /admin/partners?add=1       a new partner
 * Leaving a view with unsaved changes asks first. The rules of the form are in partner-setup.ts.
 * API: /api/membership/admin/partners. The site is static: a change shows after the next rebuild.
 */
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Checkbox, FileField, SelectField, TextArea, TextField } from '@zurichjs/design/islands/Field';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Tag } from '@zurichjs/design/islands/Tag';
import { cardClass, optionClass, optionInput } from '@zurichjs/design/recipes';
import { PARTNER_KINDS, TIERS, samePartnerName, tierInfo, type LogoVariant, type PartnerKind, type Status, type Tier } from '@zurichjs/sponsorship';
import type { PartnerView } from '../../server/partner-admin.ts';
import { api, post } from './admin-api.ts';
import { SHOWN, SHOWN_LABEL, decidedBy, flagsOf, hasTier, hostOf, setupItems, shownNow, shownOf, titles, type Decided, type SetupItem, type Shown } from './partner-setup.ts';
import { SupportedMeetups, usePublishedMeetups, type Published, type Supported } from './SupportedMeetups.tsx';
import { ChoiceGroup, SubmitButton, TextButton, optional, useFocusFirstError, useSubmitOnce } from './forms/shared.tsx';
import { Notice, STATUS_LABEL, focusHeading, follow, inputChecked, inputValue, type FieldError } from './sponsors-admin/shared.tsx';

const BASE = '/api/membership/admin/partners';
const PAGE = '/admin/partners';
const LOGO_TYPES = 'image/svg+xml,image/png,image/webp';

const KIND_LABEL: Record<PartnerKind, string> = {
  sponsor: 'Sponsor',
  venue: 'Host',
  food: 'Food and drinks',
  community: 'Community',
  conference: 'Conference',
  supporting: 'Supporting partner',
};

type View = { kind: 'list' } | { kind: 'detail'; id: string } | { kind: 'add' };
const hrefFor = (v: View) => (v.kind === 'detail' ? `${PAGE}?id=${encodeURIComponent(v.id)}` : v.kind === 'add' ? `${PAGE}?add=1` : PAGE);
function readView(): View {
  const p = new URLSearchParams(window.location.search);
  const id = p.get('id');
  return id ? { kind: 'detail', id } : p.has('add') ? { kind: 'add' } : { kind: 'list' };
}

const LEAVE = 'Leave without saving? Your changes will be lost.';
/** Tells the view above that a part of it has changes that are not saved. */
type Mark = (part: string, unsaved: boolean) => void;
function useUnsaved(mark: Mark, part: string, unsaved: boolean) {
  useEffect(() => {
    mark(part, unsaved);
    return () => mark(part, false);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one part for the view's life; only the answer changes
  }, [unsaved]);
}

export function PartnersAdmin({ onSignedOut }: { onSignedOut: () => void }) {
  const [view, setView] = useState<View>(() => readView());
  const [moved, setMoved] = useState(false);
  const [flash, setFlash] = useState('');
  const shown = useRef(view);
  shown.current = view;
  const unsaved = useRef(new Set<string>());
  const mark: Mark = (part, is) => void (is ? unsaved.current.add(part) : unsaved.current.delete(part));
  const stay = () => unsaved.current.size > 0 && !window.confirm(LEAVE);

  useEffect(() => {
    const onPop = () => {
      if (stay()) return window.history.pushState(null, '', hrefFor(shown.current));
      setFlash('');
      setMoved(true);
      setView(readView());
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (unsaved.current.size > 0) e.preventDefault();
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const go = (v: View, { notice = '', saved = false } = {}) => {
    if (!saved && stay()) return;
    window.history.pushState(null, '', hrefFor(v));
    setFlash(notice);
    setMoved(true);
    setView(v);
  };

  if (view.kind === 'detail')
    return (
      <PartnerDetail
        key={view.id}
        id={view.id}
        focus={moved}
        flash={flash}
        mark={mark}
        onBack={() => go({ kind: 'list' })}
        onOpen={(id) => go({ kind: 'detail', id })}
        onSignedOut={onSignedOut}
      />
    );
  if (view.kind === 'add')
    return (
      <AddPartner
        focus={moved}
        mark={mark}
        onBack={() => go({ kind: 'list' })}
        onOpen={(id, nothingElse) => go({ kind: 'detail', id }, { saved: nothingElse })}
        onAdded={(p) => go({ kind: 'detail', id: p.id }, { notice: `${p.name} is added.`, saved: true })}
        onSignedOut={onSignedOut}
      />
    );
  return <PartnerList focus={moved} onOpen={(id) => go({ kind: 'detail', id })} onAdd={() => go({ kind: 'add' })} onSignedOut={onSignedOut} />;
}

/** Moves focus to the view's heading when the reader arrived from another view. */
function useArrival(focus: boolean, ready = true) {
  const heading = useRef<HTMLHeadingElement>(null);
  const arrived = useRef(false);
  useEffect(() => {
    if (!ready || arrived.current) return;
    arrived.current = true;
    if (focus) focusHeading(heading.current);
  }, [ready, focus]);
  return heading;
}

/* ------------------------------------------------------------------ the list */

/** The groups of the list, in the order of the site's attention: who pays and hosts today, then partners, then the past. */
const GROUPS: { title: string; intro: string; has: (p: PartnerView) => boolean }[] = [
  { title: 'Current sponsors', intro: 'In colour on the home page. A higher tier is bigger.', has: (p) => !p.delisted && p.current && p.kinds.includes('sponsor') },
  { title: 'Current hosts', intro: 'In colour on the home page, next to the sponsors.', has: (p) => !p.delisted && p.current && p.kinds.includes('venue') },
  { title: 'Current partners', intro: 'In the first moving row on the home page.', has: (p) => !p.delisted && p.current },
  { title: 'Not set up yet', intro: 'Added with a sponsor invitation. Shown while a sponsorship runs.', has: (p) => !p.delisted && p.kinds.length === 0 },
  { title: 'Past', intro: 'In the second moving row on the home page.', has: (p) => !p.delisted },
  { title: 'Hidden', intro: 'Only named on past meetups they hosted.', has: () => true },
];

function PartnerList({ focus, onOpen, onAdd, onSignedOut }: { focus: boolean; onOpen: (id: string) => void; onAdd: () => void; onSignedOut: () => void }) {
  const [partners, setPartners] = useState<PartnerView[] | null>(null);
  const [error, setError] = useState('');
  const heading = useArrival(focus);

  useEffect(() => {
    void api<{ partners: PartnerView[] }>(BASE).then(({ status, body }) => {
      if (status === 401) return onSignedOut();
      if (status !== 200) return setError(body.error ?? 'Could not load the partners.');
      setPartners(body.partners);
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once
  }, []);

  // Each partner is listed once, in the first group that has it.
  const rest = [...(partners ?? [])];
  const groups = GROUPS.map((g) => {
    const mine = rest.filter(g.has);
    for (const p of mine) rest.splice(rest.indexOf(p), 1);
    return { ...g, partners: mine };
  }).filter((g) => g.partners.length > 0);

  return (
    <section aria-labelledby="h-partners" class="flex flex-col gap-8">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <Heading id="h-partners" size="subsection" focus={heading} class="scroll-mt-6">
          Partners
        </Heading>
        <Button variant="primary" grow href={`${PAGE}?add=1`} external={false} onClick={(e) => follow(e, onAdd)}>
          Add a partner
        </Button>
      </div>
      <p class="m-0 max-w-reading text-compact text-ink-2">Everyone the site thanks. Changes show on the site after a few minutes.</p>
      {error && <Notice kind="error">{error}</Notice>}
      {!partners && !error && <p class="m-0 text-body text-ink-2">Loading the partners…</p>}
      {partners?.length === 0 && <p class="m-0 text-body text-ink-2">No partners yet.</p>}
      {groups.map((g) => (
        <section key={g.title} class="flex flex-col gap-3" aria-label={g.title}>
          <div class="flex flex-col gap-1">
            <Heading as="h3" size="card">
              {g.title} ({g.partners.length})
            </Heading>
            <p class="m-0 text-compact text-ink-2">{g.intro}</p>
          </div>
          <ul class="m-0 grid list-none grid-cols-auto-sm gap-3 p-0">
            {g.partners.map((p) => (
              <li key={p.id} class={cardClass('outline', 'sm')}>
                <LogoBox logo={p.logos.colour} name={p.name} />
                <TextButton
                  size="body"
                  href={`${PAGE}?id=${encodeURIComponent(p.id)}`}
                  external={false}
                  class="self-start break-words"
                  onClick={(e) => follow(e, () => onOpen(p.id))}
                >
                  {p.name}
                </TextButton>
                <span class="flex flex-wrap gap-1.5">
                  {p.kinds.map((k) => (
                    <Tag key={k}>{KIND_LABEL[k]}</Tag>
                  ))}
                  {p.tier && <Tag tone="black">{tierInfo(p.tier).name}</Tag>}
                  {!p.logos.colour && <Tag tone="danger">No logo</Tag>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

type LogoFile = NonNullable<PartnerView['logos']['colour']>;

/** A logo on white, as the site's sponsor cells show it; the name when there is no file. */
function LogoBox({ logo, name }: { logo: LogoFile | null; name: string }) {
  return (
    <div class="flex h-28 items-center justify-center rounded-card border border-grey-frame bg-white p-4">
      {logo ? <img src={logo.src} alt="" class="block max-h-full max-w-full object-contain" /> : <span class="text-center text-compact font-bold">{name}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ one partner */

interface Detail {
  partner: PartnerView;
  sponsorships: { id: string; companyName: string; status: Status; tierName: string }[];
}

function usePartners() {
  const [partners, setPartners] = useState<PartnerView[]>([]);
  useEffect(() => {
    // Only to spot a duplicate or another host early: without it the server still refuses a duplicate.
    void api<{ partners: PartnerView[] }>(BASE).then(({ status, body }) => {
      if (status === 200) setPartners(body.partners);
    });
  }, []);
  return partners;
}

function PartnerDetail({
  id,
  focus,
  flash,
  mark,
  onBack,
  onOpen,
  onSignedOut,
}: {
  id: string;
  focus: boolean;
  flash: string;
  mark: Mark;
  onBack: () => void;
  onOpen: (id: string) => void;
  onSignedOut: () => void;
}) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const root = useRef<HTMLElement>(null);
  const heading = useArrival(focus, !!d);
  const published = usePublishedMeetups(onSignedOut);
  const partners = usePartners();

  useEffect(() => {
    void api<Detail>(`${BASE}/${encodeURIComponent(id)}`).then(({ status, body }) => {
      if (status === 401) return onSignedOut();
      if (status !== 200) return setError(body.error ?? 'Could not load the partner.');
      setD(body);
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per partner (the view is keyed by id)
  }, []);

  const back = (
    <TextButton href={PAGE} external={false} class="self-start" onClick={(e) => follow(e, onBack)}>
      All partners
    </TextButton>
  );
  if (error)
    return (
      <div class="flex flex-col gap-4">
        {back}
        <Notice kind="error">{error}</Notice>
      </div>
    );
  if (!d) return <p class="m-0 text-body text-ink-2">Loading the partner…</p>;
  const p = d.partner;
  // Each part of the page takes over only what it saved, so a late answer never undoes another part.
  const set = (saved: Partial<PartnerView>) => setD((x) => x && { ...x, partner: { ...x.partner, ...saved } });
  const decided = decidedBy(p.kinds, d.sponsorships);
  const shown = shownNow(p, decided);

  return (
    <article ref={root} class="flex flex-col gap-10">
      <div class="flex flex-col gap-3">
        {back}
        <Heading size="subsection" focus={heading} class="scroll-mt-6 break-words">
          {p.name}
        </Heading>
        <span class="flex flex-wrap gap-1.5">
          <Tag tone={shown === 'current' ? 'black' : 'grey'}>{shown ? SHOWN_LABEL[shown] : 'Not shown yet'}</Tag>
          {p.kinds.map((k) => (
            <Tag key={k}>{KIND_LABEL[k]}</Tag>
          ))}
        </span>
        {flash && <Notice kind="done">{flash}</Notice>}
      </div>

      <Setup items={setupItems(p, decided, published, partners)} hidden={p.delisted} root={root} />

      <Logos partner={p} mark={mark} onChanged={set} onSignedOut={onSignedOut} />

      {d.sponsorships.length > 0 && (
        <section aria-labelledby="h-partner-sponsorships" class="flex flex-col gap-3">
          <Heading as="h3" size="card" id="h-partner-sponsorships">
            Sponsorships
          </Heading>
          <ul class="m-0 flex list-none flex-col gap-2 p-0">
            {d.sponsorships.map((s) => (
              <li key={s.id} class="flex flex-wrap items-center gap-x-3 gap-y-1">
                <TextButton size="body" href={`/admin/sponsors?id=${encodeURIComponent(s.id)}`} external={false}>
                  {s.companyName}
                </TextButton>
                <span class="text-compact text-ink-2">
                  {s.tierName}, {STATUS_LABEL[s.status].toLowerCase()}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <EditPartner partner={p} sponsorships={d.sponsorships} partners={partners} published={published} mark={mark} onOpen={onOpen} onSaved={set} onSignedOut={onSignedOut} />
    </article>
  );
}

/** The field each setup step is done in, in the sections below; the logo is the first file picker. */
const SETUP_FIELD: Record<SetupItem['key'], string> = { logo: '', shown: 'kinds', website: 'url', host: 'venueName' };

/** What is left to set up, with one button per open step. */
function Setup({ items, hidden, root }: { items: SetupItem[]; hidden: boolean; root: RefObject<HTMLElement> }) {
  const open = items.filter((i) => !i.done);
  const goTo = (key: SetupItem['key']) => {
    const el = [...(root.current?.querySelectorAll('input') ?? [])].find((i) => (key === 'logo' ? i.type === 'file' : i.name === SETUP_FIELD[key]));
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  };
  return (
    <section aria-labelledby="h-partner-setup" class={cardClass('filled', 'lg')}>
      <Heading as="h3" size="card" id="h-partner-setup">
        Setup
      </Heading>
      <p class="m-0 text-body" role="status">
        {hidden
          ? 'This partner is hidden. There is nothing to set up.'
          : open.length === 0
            ? 'All done. The site shows them after a few minutes.'
            : `${open.length} of ${items.length} still to do.`}
      </p>
      {items.length > 0 && (
        <ul class="m-0 flex list-none flex-col gap-3 p-0">
          {items.map((i) => (
            <li key={i.key} class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-6">
              <span class="flex min-w-0 items-start gap-2 text-compact break-words">
                <Tag class="flex-none" tone={i.done ? 'success' : 'white'}>
                  {i.done ? 'Done' : 'To do'}
                </Tag>
                <span class="min-w-0">{i.text}</span>
              </span>
              {i.action && (
                <Button variant="secondary" grow onClick={() => goTo(i.key)}>
                  {i.action}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ logos and the hover colour */

const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;
const HEX = /^#[0-9a-f]{6}$/i;
/** Relative luminance of #rrggbb, as LogoTile does: a white logo on a dark colour, a black one on a light colour. */
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

const VARIANTS: { key: LogoVariant; title: string; hint?: string }[] = [
  { key: 'colour', title: 'Colour logo' },
  { key: 'mono', title: 'One-colour logo (optional)', hint: 'For the moving rows. Use a transparent background.' },
];

function Logos({ partner: p, mark, onChanged, onSignedOut }: { partner: PartnerView; mark: Mark; onChanged: (saved: Partial<PartnerView>) => void; onSignedOut: () => void }) {
  const [busy, setBusy] = useState<LogoVariant | null>(null);
  const [error, setError] = useState<FieldError>(null);
  const [done, setDone] = useState('');
  const [picker, setPicker] = useState(0);
  useUnsaved(mark, 'logo', !!busy);

  const change = async (variant: LogoVariant, init: RequestInit, said: string) => {
    if (busy) return;
    setBusy(variant);
    setError(null);
    setDone('');
    const { status, body } = await api<{ partner: PartnerView }>(`${BASE}/${encodeURIComponent(p.id)}/logos/${variant}`, init);
    setBusy(null);
    setPicker((n) => n + 1);
    if (status === 401) return onSignedOut();
    if (status !== 200 || !body.partner) return setError({ field: variant, message: body.error ?? 'Could not save the logo.' });
    setDone(said);
    onChanged({ logos: body.partner.logos });
  };
  const upload = (variant: LogoVariant, file: File | null) => {
    if (!file) return;
    const data = new FormData();
    data.set('file', file);
    void change(variant, { method: 'POST', body: data }, 'Logo saved. The site shows it after a few minutes.');
  };

  const [bg, setBg] = useState<string | null>(p.logoBackground);
  const err = (field: string) => (error?.field === field ? error.message : undefined);
  const hover = bg && HEX.test(bg) ? bg.toLowerCase() : null;
  const colour = p.logos.colour;
  const mono = p.logos.mono ?? colour;

  return (
    <section aria-labelledby="h-partner-logos" class="flex flex-col gap-6">
      <div class="flex flex-col gap-1">
        <Heading as="h3" size="card" id="h-partner-logos">
          Logos and hover colour
        </Heading>
        <p class="m-0 max-w-reading text-compact text-ink-2">SVG, PNG or WebP, up to 2 MB. Each file is saved when you choose it.</p>
      </div>
      {done && <Notice kind="done">{done}</Notice>}

      <div class="grid grid-cols-auto-sm gap-4">
        {VARIANTS.map((v) => {
          const logo = p.logos[v.key];
          return (
            <div key={v.key} class={cardClass('outline', 'md')}>
              <div class="flex h-28 items-center justify-center rounded-card border border-grey-frame bg-white p-4">
                {logo ? (
                  <img src={logo.src} alt={`${v.title} of ${p.name}`} class="block max-h-full max-w-full object-contain" />
                ) : (
                  <span class="text-compact text-grey-text">None</span>
                )}
              </div>
              <FileField
                key={`${v.key}-${picker}`}
                label={v.title}
                hint={v.hint}
                button={logo ? 'Replace the file' : 'Choose a file'}
                accept={LOGO_TYPES}
                fileName={busy === v.key ? 'Saving…' : logo ? `${logo.filename}, ${kb(logo.bytes)}` : null}
                disabled={!!busy}
                invalid={!!err(v.key)}
                error={err(v.key)}
                onFile={(f) => upload(v.key, f)}
              />
              {logo && (
                <TextButton class="self-start" disabled={!!busy} onClick={() => void change(v.key, { method: 'DELETE' }, 'Logo removed.')}>
                  Remove
                </TextButton>
              )}
            </div>
          );
        })}
      </div>

      <HoverColour partner={p} value={bg} onInput={setBg} mark={mark} onSaved={onChanged} onSignedOut={onSignedOut} />

      {colour && (
        <div class="flex flex-col gap-3">
          <Heading as="h4" size="card">
            How it looks
          </Heading>
          <div class="grid max-w-wide grid-cols-auto-sm gap-3">
            <Preview caption="Among the sponsors and hosts">
              <div class="flex h-28 items-center justify-center rounded-card border border-grey-frame bg-white p-4">
                <img src={colour.src} alt="" class="block max-h-full max-w-full object-contain" />
              </div>
            </Preview>
            <Preview caption={hover ? 'When someone points at it' : 'When someone points at it: no change'}>
              {/* eslint-disable-next-line no-restricted-syntax -- the hover colour is the partner's own, typed here, as a CSS custom property */}
              <div class="flex h-28 items-center justify-center rounded-card border border-grey-frame bg-(--logo-bg) p-4" style={{ '--logo-bg': hover ?? 'var(--color-white)' }}>
                <img
                  src={hover ? mono!.src : colour.src}
                  alt=""
                  class={
                    hover
                      ? luminance(hover) > 0.5
                        ? 'block max-h-full max-w-full object-contain brightness-0'
                        : 'block max-h-full max-w-full object-contain brightness-0 invert'
                      : 'block max-h-full max-w-full object-contain'
                  }
                />
              </div>
            </Preview>
            <Preview caption="In a moving row">
              <div class="flex h-28 items-center justify-center rounded-card border border-grey-frame bg-white p-4">
                <img src={mono!.src} alt="" class="block max-h-full max-w-full object-contain opacity-50 brightness-0" />
              </div>
            </Preview>
          </div>
        </div>
      )}
    </section>
  );
}

/** The colour their cell turns: one picker, saved and removed on its own. */
function HoverColour({
  partner: p,
  value,
  onInput,
  mark,
  onSaved,
  onSignedOut,
}: {
  partner: PartnerView;
  value: string | null;
  onInput: (v: string | null) => void;
  mark: Mark;
  onSaved: (saved: Partial<PartnerView>) => void;
  onSignedOut: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const { busy, run } = useSubmitOnce();
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [picking, setPicking] = useState(false);
  const open = picking || value !== null;
  const changed = value !== p.logoBackground;
  useUnsaved(mark, 'hover', changed);
  const colourInput = () => form.current?.querySelector<HTMLInputElement>('input[type="color"]');
  // The picker starts at the colour the browser gives it, so what it shows is what Save saves.
  useEffect(() => {
    if (!picking) return;
    onInput(colourInput()?.value ?? null);
    colourInput()?.focus();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only when the picker opens
  }, [picking]);

  const save = (logoBackground: string | null) =>
    run(async () => {
      setError('');
      setDone('');
      const { status, body } = await post<{ partner: PartnerView }>(`${BASE}/${encodeURIComponent(p.id)}`, { logoBackground });
      if (status === 401) return onSignedOut();
      if (status !== 200 || !body.partner) return setError(body.error ?? 'Could not save the hover colour.');
      setPicking(false);
      onInput(body.partner.logoBackground);
      onSaved({ logoBackground: body.partner.logoBackground });
      setDone(logoBackground ? 'Hover colour saved. The site shows it after a few minutes.' : 'Hover colour removed.');
    });
  const remove = () => {
    if (p.logoBackground) return void save(null);
    setPicking(false);
    onInput(null);
  };

  return (
    <form
      ref={form}
      class={cardClass('outline', 'md', 'max-w-form')}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save(value);
      }}
    >
      {open ? (
        <TextField
          label={`Hover colour${value ? `: ${value}` : ''}`}
          hint="Their cell turns this colour when someone points at it."
          name="logoBackground"
          type="color"
          {...(value ? { value } : {})}
          invalid={!!error}
          error={error}
          onInput={(e) => {
            setDone('');
            onInput(inputValue(e));
          }}
        />
      ) : (
        <p class="m-0 text-compact">
          <span class="font-bold">No hover colour.</span> Their cell stays white.
        </p>
      )}
      {changed && !busy && <p class="m-0 text-compact">This colour is not saved yet.</p>}
      {done && <Notice kind="done">{done}</Notice>}
      <div class="flex flex-wrap gap-3">
        {open ? (
          <>
            <SubmitButton busy={busy} grow>
              {busy ? 'Saving…' : 'Save hover colour'}
            </SubmitButton>
            <Button variant="secondary" grow disabled={busy} onClick={remove}>
              Remove hover colour
            </Button>
          </>
        ) : (
          <Button variant="secondary" grow onClick={() => setPicking(true)}>
            Add a hover colour
          </Button>
        )}
      </div>
    </form>
  );
}

function Preview({ caption, children }: { caption: string; children: ComponentChildren }) {
  return (
    <figure class="m-0 flex flex-col gap-1.5">
      {children}
      <figcaption class="text-meta text-grey-text">{caption}</figcaption>
    </figure>
  );
}

/* ------------------------------------------------------------------ details */

interface Form {
  name: string;
  url: string;
  kinds: PartnerKind[];
  shown: Shown | '';
  tier: '' | Tier;
  description: string;
  blurb: string;
  allowReferrer: boolean;
  /** The first is the name in the form; the others are other spellings. */
  venueNames: string[];
  supportedEvents: Supported[];
}
const formOf = (p?: PartnerView): Form => ({
  name: p?.name ?? '',
  url: p?.url ?? '',
  kinds: p?.kinds ?? [],
  // Nothing is chosen for a new partner, or for one without a kind.
  shown: !p || (p.kinds.length === 0 && !p.delisted) ? '' : shownOf(p),
  tier: p?.tier ?? '',
  description: p?.description ?? '',
  blurb: p?.blurb ?? '',
  allowReferrer: p?.allowReferrer ?? false,
  venueNames: p?.venueNames ?? [],
  supportedEvents: p?.supportedEvents ?? [],
});
const cleanNames = (names: string[]) => names.map((n) => n.trim()).filter(Boolean);
const same = (a: Form, b: Form) => JSON.stringify({ ...a, venueNames: cleanNames(a.venueNames) }) === JSON.stringify({ ...b, venueNames: cleanNames(b.venueNames) });

/** What the board has to choose and has not, if anything. */
function missing(f: Form, decided: Decided): FieldError {
  if (!f.name.trim()) return { field: 'name', message: 'Add the name.' };
  if (decided === 'waiting') return null;
  if (f.kinds.length === 0) return { field: 'kinds', message: 'Choose at least one.' };
  if (!f.shown && !decided) return { field: 'shown', message: 'Choose how they are shown.' };
  return null;
}

/** The changes to save: never a choice their sponsorship makes instead. */
function payload(f: Form, p: PartnerView, decided: Decided) {
  const { shown, tier, kinds, ...rest } = f;
  const hidden = shown === 'hidden';
  return {
    ...rest,
    venueNames: cleanNames(f.venueNames),
    ...(decided === 'waiting' ? {} : { kinds }),
    ...(!decided && shown ? flagsOf(shown) : hidden !== p.delisted ? flagsOf(hidden ? 'hidden' : decided === 'running' ? 'current' : 'past') : {}),
    ...(hasTier(kinds, shown, decided) ? { tier: tier || null } : losesTier(f, p, decided) ? { tier: null } : {}),
  };
}
/** The tier was theirs to choose, and what is chosen now has none. */
const losesTier = (f: Form, p: PartnerView, decided: Decided) => !!p.tier && hasTier(p.kinds, shownOf(p), decided) && !hasTier(f.kinds, f.shown, decided);

interface FieldsProps {
  f: Form;
  set: (patch: Partial<Form>) => void;
  err: (field: string) => string | undefined;
}

/** The four things every partner has. */
function MainFields({
  f,
  set,
  err,
  decided,
  before = '',
  match,
  onOpen,
  children,
}: FieldsProps & {
  decided: Decided;
  /** How they were shown before they were hidden here. */
  before?: Shown | '';
  /** Another partner with this name. */
  match: Pick<PartnerView, 'id' | 'name'> | undefined;
  onOpen: (id: string) => void;
  /** Under what they do: what one of the choices adds. */
  children?: ComponentChildren;
}) {
  return (
    <>
      <div class="flex flex-col gap-3">
        <TextField label="Name" name="name" maxLength={200} value={f.name} invalid={!!err('name')} error={err('name')} onInput={(e) => set({ name: inputValue(e) })} />
        <div aria-live="polite">
          {match && (
            <div class="flex flex-wrap items-center gap-3">
              {!err('name') && <span class="min-w-0 text-compact break-words">{match.name} is already a partner.</span>}
              <Button variant="secondary" grow href={`${PAGE}?id=${encodeURIComponent(match.id)}`} external={false} onClick={(e) => follow(e, () => onOpen(match.id))}>
                Open {match.name}
              </Button>
            </div>
          )}
        </div>
      </div>
      <TextField
        label={optional('Website')}
        name="url"
        type="url"
        placeholder="example.com"
        maxLength={500}
        value={f.url}
        invalid={!!err('url')}
        error={err('url')}
        onInput={(e) => set({ url: inputValue(e) })}
      />
      {decided !== 'waiting' && (
        <ChoiceGroup legend="What do they do for ZurichJS?" error={err('kinds')} class="flex flex-wrap gap-2">
          {PARTNER_KINDS.map((k) => (
            <label key={k} class={optionClass(!!err('kinds'))}>
              <input
                type="checkbox"
                name="kinds"
                value={k}
                checked={f.kinds.includes(k)}
                aria-invalid={!!err('kinds') || undefined}
                onChange={() =>
                  set({
                    kinds: PARTNER_KINDS.filter((x) => (x === k) !== f.kinds.includes(x)),
                    ...(k === 'venue' && !f.kinds.includes(k) && f.venueNames.length === 0 && f.name.trim() ? { venueNames: [f.name.trim()] } : {}),
                  })
                }
                class={optionInput}
              />
              <span>{KIND_LABEL[k]}</span>
            </label>
          ))}
        </ChoiceGroup>
      )}
      {children}
      <ShownChoice f={f} set={set} err={err} decided={decided} before={before} />
    </>
  );
}

const DECIDED_TEXT: Record<NonNullable<Decided>, string> = {
  running: 'They are a current supporter while their sponsorship runs.',
  ended: 'Their sponsorship has ended. They are a past supporter.',
  waiting: 'They are shown as a sponsor once their sponsorship starts. Nothing to choose yet.',
};

/** One choice; where their sponsorship makes it, a sentence, and hiding them is a step of its own. */
function ShownChoice({ f, set, err, decided, before }: FieldsProps & { decided: Decided; before: Shown | '' }) {
  if (decided) {
    const hidden = f.shown === 'hidden';
    return (
      <div class="flex flex-col items-start gap-2">
        <span class="text-compact font-bold">How are they shown?</span>
        <p class="m-0 text-compact" role="status">
          {hidden ? 'Hidden, whatever their sponsorship says.' : DECIDED_TEXT[decided]}
        </p>
        <TextButton onClick={() => set({ shown: hidden ? before : 'hidden' })}>{hidden ? 'Show them again' : 'Hide them instead'}</TextButton>
      </div>
    );
  }
  return (
    <ChoiceGroup
      legend="How are they shown?"
      radio
      hint={f.shown === 'hidden' && 'They are only named on past meetups they hosted.'}
      error={err('shown')}
      class="flex flex-wrap gap-2"
    >
      {SHOWN.map((v) => (
        <label key={v} class={optionClass(!!err('shown'))}>
          <input type="radio" name="shown" value={v} checked={f.shown === v} onChange={() => set({ shown: v })} class={optionInput} />
          <span>{SHOWN_LABEL[v]}</span>
        </label>
      ))}
    </ChoiceGroup>
  );
}

/** The host's name in meetup locations, with the meetups it matches as it is typed. */
function HostName({ f, set, err, id, published, partners }: FieldsProps & { id: string; published: Published; partners: PartnerView[] }) {
  const names = cleanNames(f.venueNames);
  const { hosts, taken } = hostOf(id, names, published.meetups ?? [], partners);
  return (
    <div class="flex flex-col gap-2">
      <TextField
        label="Their name in meetup locations"
        name="venueName"
        maxLength={100}
        value={f.venueNames[0] ?? ''}
        invalid={!!err('venueNames')}
        error={err('venueNames')}
        onInput={(e) => set({ venueNames: [inputValue(e), ...f.venueNames.slice(1)] })}
      />
      <div role="status" class="flex flex-col gap-1 text-compact text-ink-2">
        {published.failed ? (
          <span>The meetups did not load, so we cannot check this name. You can still save.</span>
        ) : !published.meetups ? (
          <span>Loading the meetups…</span>
        ) : names.length === 0 ? (
          <span>Add a name to match their meetups.</span>
        ) : hosts.length > 0 ? (
          <span>Host of: {titles(hosts)}.</span>
        ) : (
          taken.length === 0 && <span>No meetup has this name in its location yet. You can add another spelling under More details.</span>
        )}
        {taken.map((m) => (
          <span key={m.slug}>
            {m.by.name} is already the host of {m.title}.
          </span>
        ))}
      </div>
    </div>
  );
}

/** Other spellings of a host's name: one per row. */
function OtherSpellings({ f, set }: Pick<FieldsProps, 'f' | 'set'>) {
  const root = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<'last' | 'add' | null>(null);
  useEffect(() => {
    if (!focus) return;
    const el = focus === 'last' ? [...(root.current?.querySelectorAll<HTMLElement>('input') ?? [])].at(-1) : root.current?.querySelector<HTMLElement>('[data-add] button');
    el?.focus();
    setFocus(null);
  }, [focus]);
  const [first = '', ...others] = f.venueNames;
  const put = (rows: string[]) => set({ venueNames: [first, ...rows] });
  return (
    <ChoiceGroup legend="Other spellings" hint="When a meetup location writes their name differently.">
      <div ref={root} class="flex flex-col gap-3">
        {others.map((n, i) => (
          // oxlint-disable-next-line react/no-array-index-key -- a row has nothing but its position
          <div key={i} class="flex flex-col gap-2 md:flex-row md:items-end md:gap-4">
            <TextField label={`Spelling ${i + 1}`} maxLength={100} class="min-w-0 flex-1" value={n} onInput={(e) => put(others.map((x, j) => (j === i ? inputValue(e) : x)))} />
            <TextButton
              class="self-start md:self-end md:py-3"
              onClick={() => {
                put(others.filter((_, j) => j !== i));
                setFocus('add');
              }}
            >
              Remove<span class="sr-only"> {n || `spelling ${i + 1}`}</span>
            </TextButton>
          </div>
        ))}
        <span class="flex" data-add>
          <TextButton
            onClick={() => {
              put([...others, '']);
              setFocus('last');
            }}
          >
            Add a spelling
          </TextButton>
        </span>
      </div>
    </ChoiceGroup>
  );
}

const MAIN_FIELDS = ['name', 'url', 'kinds', 'shown'];
const MORE_FIELDS = ['description', 'blurb', 'allowReferrer', 'venueNames'];
const FIELDS = [...MAIN_FIELDS, ...MORE_FIELDS, 'tier', 'supportedEvents'];

function EditPartner({
  partner: p,
  sponsorships,
  partners,
  published,
  mark,
  onOpen,
  onSaved,
  onSignedOut,
}: {
  partner: PartnerView;
  sponsorships: Detail['sponsorships'];
  partners: PartnerView[];
  published: Published;
  mark: Mark;
  onOpen: (id: string) => void;
  onSaved: (saved: Partial<PartnerView>) => void;
  onSignedOut: () => void;
}) {
  const [f, setF] = useState(() => formOf(p));
  const [more, setMore] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(form);
  const { busy, run } = useSubmitOnce();
  const [error, setError] = useState<FieldError>(null);
  const [done, setDone] = useState('');
  const err = (field: string) => (error?.field === field ? error.message : undefined);
  const set = (patch: Partial<Form>) => {
    setDone('');
    if (error?.field && error.field in patch) setError(null);
    setF((x) => ({ ...x, ...patch }));
  };
  const decided = decidedBy(f.kinds, sponsorships);
  const sponsor = f.kinds.includes('sponsor');
  const host = f.kinds.includes('venue');
  useUnsaved(mark, 'details', !same(f, formOf(p)));
  const match = f.name === p.name ? undefined : partners.find((x) => x.id !== p.id && samePartnerName(x.name, f.name));

  const refuse = (e: NonNullable<FieldError>) => {
    setError(e);
    if (MORE_FIELDS.includes(e.field ?? '')) setMore(true);
    focusError();
  };
  const save = () =>
    run(async () => {
      setError(null);
      setDone('');
      const open = match ? { field: 'name', message: `${match.name} is already a partner. Open it instead.` } : missing(f, decided);
      if (open) return refuse(open);
      const { status, body } = await post<{ partner: PartnerView }>(`${BASE}/${encodeURIComponent(p.id)}`, payload(f, p, decided));
      if (status === 401) return onSignedOut();
      if (status !== 200 || !body.partner) return refuse({ field: body.field, message: body.error ?? 'Could not save the partner.' });
      const { logos: _logos, logoBackground: _colour, ...saved } = body.partner;
      onSaved(saved);
      // What was typed while it saved stays, as an unsaved change.
      setF((x) => (x === f ? formOf(body.partner) : x));
      setDone('Saved. The site shows it after a few minutes.');
    });

  return (
    <section aria-labelledby="h-partner-details" class="flex flex-col gap-4">
      <Heading as="h3" size="card" id="h-partner-details">
        Details
      </Heading>
      <form
        ref={form}
        class={cardClass('outline', 'lg')}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <MainFields f={f} set={set} err={err} decided={decided} before={p.delisted ? '' : formOf(p).shown} match={match} onOpen={onOpen}>
          {host && decided !== 'waiting' && <HostName f={f} set={set} err={err} id={p.id} published={published} partners={partners} />}
        </MainFields>
        {hasTier(f.kinds, f.shown, decided) && (
          <SelectField
            label={optional('Sponsorship tier')}
            name="tier"
            value={f.tier}
            invalid={!!err('tier')}
            error={err('tier')}
            onChange={(e) => set({ tier: inputValue(e) as Form['tier'] })}
          >
            <option value="">No tier</option>
            {TIERS.map((t) => (
              <option key={t.key} value={t.key}>
                {t.name}
              </option>
            ))}
          </SelectField>
        )}
        {losesTier(f, p, decided) && p.tier && (
          <p class="m-0 text-compact" role="status">
            Saving removes their {tierInfo(p.tier).name} tier. Only current sponsors have one.
          </p>
        )}
        <SupportedMeetups value={f.supportedEvents} onChange={(supportedEvents) => set({ supportedEvents })} error={err('supportedEvents')} published={published} />
        <details open={more} onToggle={(e) => setMore((e.target as HTMLDetailsElement).open)}>
          <summary class="cursor-pointer py-2.5 text-compact font-bold">More details</summary>
          <div class="flex flex-col gap-5 pt-4">
            <TextField
              label={optional('In a few words')}
              name="description"
              placeholder="IT recruitment in Switzerland"
              maxLength={500}
              value={f.description}
              invalid={!!err('description')}
              error={err('description')}
              onInput={(e) => set({ description: inputValue(e) })}
            />
            {sponsor && (
              <>
                <TextArea
                  label={optional('In their own words')}
                  name="blurb"
                  rows={3}
                  maxLength={2000}
                  value={f.blurb}
                  invalid={!!err('blurb')}
                  error={err('blurb')}
                  onInput={(e) => set({ blurb: inputValue(e) })}
                />
                <Checkbox label="Tell their website that visitors come from ZurichJS" checked={f.allowReferrer} onChange={(e) => set({ allowReferrer: inputChecked(e) })} />
              </>
            )}
            {host && <OtherSpellings f={f} set={set} />}
          </div>
        </details>
        {error && !FIELDS.includes(error.field ?? '') && <Notice kind="error">{error.message}</Notice>}
        {done && <Notice kind="done">{done}</Notice>}
        <SubmitButton busy={busy} grow class="self-start">
          {busy ? 'Saving…' : 'Save details'}
        </SubmitButton>
      </form>
    </section>
  );
}

function AddPartner({
  focus,
  mark,
  onBack,
  onOpen,
  onAdded,
  onSignedOut,
}: {
  focus: boolean;
  mark: Mark;
  onBack: () => void;
  onOpen: (id: string, nothingElse: boolean) => void;
  onAdded: (p: PartnerView) => void;
  onSignedOut: () => void;
}) {
  const [f, setF] = useState(() => formOf());
  const form = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(form);
  const { busy, run } = useSubmitOnce();
  const [error, setError] = useState<FieldError>(null);
  const [taken, setTaken] = useState<Pick<PartnerView, 'id' | 'name'>>();
  const heading = useArrival(focus);
  const partners = usePartners();
  const err = (field: string) => (error?.field === field ? error.message : undefined);
  useUnsaved(mark, 'add', !same(f, formOf()));
  const match = [...partners, ...(taken ? [taken] : [])].find((x) => samePartnerName(x.name, f.name));

  const set = (patch: Partial<Form>) => {
    if (error?.field && error.field in patch) setError(null);
    setF((x) => ({ ...x, ...patch }));
  };
  const refuse = (e: NonNullable<FieldError>) => {
    setError(e);
    focusError();
  };
  const add = () =>
    run(async () => {
      setError(null);
      const open = match ? { field: 'name', message: `${match.name} is already a partner. Open it instead.` } : missing(f, null);
      if (open) return refuse(open);
      const { name, url, kinds, shown } = f;
      const { status, body } = await post<{ partner: PartnerView }>(BASE, {
        name,
        url,
        kinds,
        ...(shown ? flagsOf(shown) : {}),
        ...(kinds.includes('venue') ? { venueNames: [name.trim().slice(0, 100)] } : {}),
      });
      if (status === 401) return onSignedOut();
      if (status === 409 && body.partner) setTaken(body.partner);
      if (status !== 200 || !body.partner) return refuse({ field: body.field, message: body.error ?? 'Could not add the partner.' });
      onAdded(body.partner);
    });

  return (
    <section aria-labelledby="h-add-partner" class="flex flex-col gap-6">
      <TextButton href={PAGE} external={false} class="self-start" onClick={(e) => follow(e, onBack)}>
        All partners
      </TextButton>
      <Heading id="h-add-partner" size="subsection" focus={heading} class="scroll-mt-6">
        Add a partner
      </Heading>
      <form
        ref={form}
        class={cardClass('outline', 'lg')}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <MainFields f={f} set={set} err={err} decided={null} match={match} onOpen={(id) => onOpen(id, same({ ...f, name: '', venueNames: [] }, formOf()))} />
        {error && !MAIN_FIELDS.includes(error.field ?? '') && <Notice kind="error">{error.message}</Notice>}
        <div class="flex flex-wrap gap-3">
          <SubmitButton busy={busy} grow>
            {busy ? 'Adding…' : 'Add partner'}
          </SubmitButton>
          <Button variant="secondary" grow href={PAGE} external={false} onClick={(e) => follow(e, onBack)}>
            Cancel
          </Button>
        </div>
        <p class="m-0 text-compact text-ink-2">You add the logo next.</p>
      </form>
    </section>
  );
}
