/**
 * Adding a sponsor (/admin/sponsors?add=new|invite|import). The first question decides the rest:
 * a company that will pay online is invited (they sign and pay by card), one that already paid by
 * bank transfer is recorded as running. Their partner is found by the company name, and a summary
 * says what happens before anything is sent. Closes on success and opens the new sponsor.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Checkbox, ChipGroup, SelectField, TextArea, TextField } from '@zurichjs/design/islands/Field';
import { Heading } from '@zurichjs/design/islands/Heading';
import { cardClass } from '@zurichjs/design/recipes';
import { CYCLES, PARTNER_ID, TIERS, bundleLabel, chf, fee, feeLabel, partnerIdFor, tierInfo, type Cycle, type Tier } from '@zurichjs/sponsorship';
import { longDate } from '../../../server/dates.ts';
import { isEmail } from '../../../server/http.ts';
import { CHECK_DAY, PAID_BEFORE_START, STARTS_AFTER_MEETUPS, isRealDay } from '../../../server/sponsor-input.ts';
import type { AdminSponsorView } from '../../../server/sponsor.ts';
import type { PartnerView } from '../../../server/partner-admin.ts';
import { UNKNOWN_WRITE, post } from '../admin-api.ts';
import { SubmitButton, TextButton, optional, useFocusFirstError, useSubmitOnce } from '../forms/shared.tsx';
import { BASE, MeetupPicker, Notice, focusHeading, francs, inputChecked, inputValue, listPrice, partnerOption, partnersNamed, today, useMeetups, usePartners } from './shared.tsx';

type Mode = 'invite' | 'import';
/** `new` is the first question, not answered yet. */
export type AddMode = Mode | 'new';

/** The partner the sponsorship gets: one we have, a new one, one to choose first, or one chosen later. */
type Partner = { kind: 'use'; partner: PartnerView } | { kind: 'new' } | { kind: 'ask' } | { kind: 'later' };

const FIELDS = ['companyName', 'contactName', 'contactEmail', 'partnerId', 'eventIds', 'pricePerMeetup', 'startedAt', 'paidUntil', 'notes', 'message'];
/** The day after: what is stored is the first day not paid for, what people know is the last day paid. */
const dayAfter = (iso: string) => new Date(Date.parse(`${iso}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const cycleOption = (tier: Tier, c: Cycle) => (c === 'once' ? 'Once, for chosen meetups' : `${CYCLES.find((x) => x.key === c)!.label}, ${feeLabel(tier, c)}`);

export function AddSponsor({
  mode,
  focus,
  onMode,
  onBack,
  onAdded,
  onOpen,
  onSignedOut,
}: {
  mode: AddMode;
  focus: boolean;
  onMode: (m: AddMode) => void;
  onBack: () => void;
  onAdded: (id: string, notice: string) => void;
  onOpen: (id: string) => void;
  onSignedOut: () => void;
}) {
  const [f, setF] = useState({
    companyName: '',
    contactName: '',
    contactEmail: '',
    tier: 'supporter' as Tier,
    cycle: 'yearly' as Cycle,
    eventIds: [] as string[],
    pricePerMeetup: '',
    partnerId: '',
    startedAt: '',
    paidThrough: '',
    sendEmail: true,
    message: '',
    notes: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState('');
  const [taken, setTaken] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [extra, setExtra] = useState(false);
  const { busy, run } = useSubmitOnce();
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(form);
  const imported = mode === 'import';
  const once = f.cycle === 'once';
  const { meetups, error: meetupsError } = useMeetups(once, onSignedOut);
  const { partners, retry } = usePartners(true, onSignedOut);

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    const field = k === 'paidThrough' ? 'paidUntil' : k;
    setErrors(({ [field]: _gone, ...rest }) => rest);
    if (k === 'contactEmail') setTaken(undefined);
  };

  useEffect(() => {
    if (focus) focusHeading(heading.current);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- on arrival only
  }, []);

  useEffect(() => {
    if (choosing) form.current?.querySelector<HTMLElement>('[name="partnerId"]')?.focus();
  }, [choosing]);

  const company = f.companyName.trim();
  const contact = f.contactName.trim();
  const email = f.contactEmail.trim();
  const first = contact.split(/\s+/)[0];

  /* ---------------------------------------------------------------- the partner */

  const list = Array.isArray(partners) ? partners : [];
  const named = partnersNamed(list, company);
  const chosen = list.find((p) => p.id === f.partnerId);
  // An empty list is not seeded yet: a partner made now would keep the seed from adding the real one.
  const canMake = list.length > 0 && !named.length && PARTNER_ID.test(partnerIdFor(company));
  const partner: Partner = chosen
    ? { kind: 'use', partner: chosen }
    : named.length === 1
      ? { kind: 'use', partner: named[0]! }
      : { kind: named.length ? 'ask' : canMake ? 'new' : 'later' };
  // Refused as new because it exists: once it is found, there is nothing left to choose.
  const using = partner.kind === 'use' ? partner.partner.id : null;
  useEffect(() => {
    if (using) setErrors(({ partnerId: _gone, ...rest }) => rest);
  }, [using]);
  const chooser = choosing || partner.kind === 'ask';

  const partnerText = () => {
    if (partners === 'failed') return 'The partners did not load. You can choose one later.';
    if (!partners) return 'Loading the partners. You can also choose one later.';
    if (partner.kind === 'later') return 'You can choose their partner later.';
    if (partner.kind === 'new') return 'We’ll add them as a new partner.';
    if (partner.kind === 'ask') return 'More than one partner has this name.';
    const { name, logos, url, delisted } = partner.partner;
    if (delisted) return `${name} is hidden, so this sponsorship will not show on the site.`;
    const has = [logos.colour && 'logo', url && 'link'].filter(Boolean).join(' and ');
    return has ? `We’ll use ${name}’s ${has}.` : `We’ll use ${name}. You can add their logo and link under Partners.`;
  };

  /* ---------------------------------------------------------------- what cannot be right */

  const price = francs(f.pricePerMeetup);
  const priceOk = price === null || (Number.isInteger(price) && price >= 1 && price <= 100_000);
  const covered = once ? (meetups ?? []).filter((m) => f.eventIds.includes(m.id)) : [];
  const lastMeetup = covered
    .map((m) => m.date)
    .sort()
    .at(-1);
  // As they are typed; a half-typed date says nothing until the form is sent.
  const live: Record<string, string | false | undefined> = {
    pricePerMeetup: once && !priceOk && 'Use a whole number, from 1 to 100’000.',
    paidUntil: imported && !once && isRealDay(f.startedAt) && isRealDay(f.paidThrough) && f.paidThrough < f.startedAt && PAID_BEFORE_START,
    startedAt: imported && once && isRealDay(f.startedAt) && !!lastMeetup && f.startedAt > lastMeetup && STARTS_AFTER_MEETUPS,
  };
  const err = (field: string) => live[field] || errors[field];
  const field = (name: string) => ({ name, invalid: !!err(name), error: err(name) || (name in live ? '' : undefined) });

  const missing = (): Record<string, string> => ({
    ...(company ? {} : { companyName: 'Add the company.' }),
    ...(contact ? {} : { contactName: 'Add the contact’s name.' }),
    ...(isEmail(email) ? {} : { contactEmail: email ? 'Check this email.' : 'Add the contact’s email.' }),
    ...(partner.kind === 'ask' ? { partnerId: 'Choose a partner.' } : {}),
    ...(once && !covered.length ? { eventIds: 'Choose at least one meetup.' } : {}),
    ...(imported && !isRealDay(f.startedAt) ? { startedAt: f.startedAt ? CHECK_DAY : 'Add the day it started.' } : {}),
    ...(imported && !once && !isRealDay(f.paidThrough) ? { paidUntil: f.paidThrough ? CHECK_DAY : 'Add the last day they paid for.' } : {}),
  });

  /* ---------------------------------------------------------------- what happens */

  const summary = () => {
    const needs = { ...missing(), ...Object.fromEntries(Object.entries(live).filter(([, v]) => v)) };
    const LABEL: Record<string, string> = {
      companyName: 'company',
      contactName: 'contact name',
      contactEmail: 'contact email',
      partnerId: 'partner',
      eventIds: 'meetups',
      pricePerMeetup: 'price',
      startedAt: 'start date',
      paidUntil: 'last day paid',
    };
    const open = FIELDS.filter((k) => k in needs).map((k) => LABEL[k]);
    if (open.length) return `Still needed: ${open.join(', ')}.`;
    const tier = tierInfo(f.tier).name;
    const pays = once ? bundleLabel(f.tier, covered.length, price) : feeLabel(f.tier, f.cycle);
    const site =
      partner.kind === 'use'
        ? partner.partner.delisted
          ? `${partner.partner.name} stays hidden on the site.`
          : `The site shows them as ${partner.partner.name}.`
        : partner.kind === 'new'
          ? `The site shows them as ${company}, a new partner. Add their logo under Partners.`
          : 'You choose their partner later.';
    const last = once ? lastMeetup : f.paidThrough;
    const overdue = last && last < today() ? ' That day has passed, so it shows as overdue.' : '';
    return [
      f.sendEmail ? `${contact} gets an email at ${email}.` : 'Nobody gets an email. You can send it later.',
      imported
        ? `${company} is a ${tier} from now on: ${pays}, paid through ${longDate(last!)}.${overdue}`
        : `${company} signs online and pays ${pays} by card. Then they are a ${tier}.`,
      site,
    ].join(' ');
  };
  const button = () => {
    if (!f.sendEmail) return 'Add without email';
    if (imported) return first ? `Add and email ${first}` : 'Add and email';
    return first ? `Send invitation to ${first}` : 'Send invitation';
  };

  /* ---------------------------------------------------------------- sending */

  const refuse = (found: Record<string, string>) => {
    setErrors(found);
    if (found.partnerId) setChoosing(true);
    if (found.notes || found.message) setExtra(true);
    focusError();
  };

  const submit = (e: Event) => {
    e.preventDefault();
    void run(async () => {
      setFailure('');
      setTaken(undefined);
      const found = missing();
      if (Object.keys(found).length || Object.values(live).some(Boolean)) return refuse(found);
      setErrors({});
      const { status, body } = await post<{ sponsor?: AdminSponsorView; emailed?: number; sponsorId?: string; outcome?: string }>(BASE, {
        mode,
        companyName: company,
        contactName: contact,
        contactEmail: email,
        tier: f.tier,
        cycle: f.cycle,
        eventIds: once ? covered.map((m) => m.id) : undefined,
        pricePerMeetup: once ? price : undefined,
        startedAt: imported ? f.startedAt : undefined,
        paidUntil: imported && !once ? dayAfter(f.paidThrough) : undefined,
        message: f.sendEmail && f.message ? f.message : undefined,
        ...(partner.kind === 'use' ? { partnerId: partner.partner.id } : partner.kind === 'new' ? { newPartner: true } : {}),
        notes: f.notes || undefined,
        sendEmail: f.sendEmail,
      });
      if (status === 401) return onSignedOut();
      if (status === 200 && body.sponsor) {
        const sent = f.sendEmail ? (body.emailed ? ` ${contact} was emailed.` : ' The email was not sent. Send it again from Contacts.') : ' Nobody was emailed.';
        return onAdded(body.sponsor.id, `${body.sponsor.companyName} ${imported ? 'added' : 'invited'}.${sent}`);
      }
      setTaken(body.sponsorId);
      if (body.field && FIELDS.includes(body.field)) {
        // Someone may have added this partner meanwhile: look again, so it is found.
        if (body.field === 'partnerId') retry();
        return refuse({ [body.field]: body.error ?? 'Check this.' });
      }
      // The same contact is never added twice: a second try finds what the first one saved.
      const unknown = status === 0 || body.outcome === 'unknown' || body.error === UNKNOWN_WRITE;
      setFailure(unknown ? 'We don’t know if this worked. Try again: nobody is added twice.' : (body.error ?? 'This did not work. Try again.'));
    });
  };

  return (
    <section aria-labelledby="h-add" class="flex flex-col gap-6">
      <div class="flex flex-col items-start gap-4">
        <TextButton onClick={onBack}>Back to sponsors</TextButton>
        <Heading id="h-add" size="subsection" focus={heading} class="scroll-mt-header">
          Add a sponsor
        </Heading>
      </div>
      <form ref={form} class={cardClass('outline', 'lg')} noValidate onSubmit={submit}>
        <ChipGroup<AddMode>
          label="How do they pay?"
          value={mode}
          onChange={(m) => {
            setErrors({});
            setFailure('');
            onMode(m);
          }}
          options={[
            { value: 'invite', label: 'They will pay online' },
            { value: 'import', label: 'They already paid us' },
          ]}
        />
        {mode !== 'new' && (
          <>
            <div class="grid grid-cols-auto-sm gap-4">
              <TextField label="Company" {...field('companyName')} autoComplete="off" maxLength={200} value={f.companyName} onInput={(e) => set('companyName', inputValue(e))} />
              <TextField
                label="Contact name"
                {...field('contactName')}
                autoComplete="off"
                maxLength={200}
                value={f.contactName}
                onInput={(e) => set('contactName', inputValue(e))}
              />
              <TextField
                label="Contact email"
                {...field('contactEmail')}
                type="email"
                autoComplete="off"
                maxLength={254}
                value={f.contactEmail}
                onInput={(e) => set('contactEmail', inputValue(e))}
              />
            </div>
            {taken && (
              <TextButton class="self-start" onClick={() => onOpen(taken)}>
                Open that sponsorship
              </TextButton>
            )}
            {company && (
              <div class="flex flex-col items-start gap-3">
                <p class="m-0 text-compact" aria-live="polite">
                  {partnerText()}
                </p>
                {partners === 'failed' && <TextButton onClick={retry}>Load the partners again</TextButton>}
                {list.length > 0 && !chooser && <TextButton onClick={() => setChoosing(true)}>Choose another</TextButton>}
                {list.length > 0 && chooser && (
                  <SelectField
                    label="Partner"
                    {...field('partnerId')}
                    class="w-full max-w-form"
                    value={partner.kind === 'use' ? partner.partner.id : ''}
                    onChange={(e) => set('partnerId', inputValue(e))}
                  >
                    {named.length !== 1 && (
                      <option value="">{partner.kind === 'ask' || named.length ? 'Choose a partner' : canMake ? `New partner: ${company}` : 'Choose later'}</option>
                    )}
                    {list.map(partnerOption)}
                  </SelectField>
                )}
              </div>
            )}
            <ChipGroup label="Tier" value={f.tier} onChange={(v) => set('tier', v)} options={TIERS.map((t) => ({ value: t.key, label: t.name }))} />
            <ChipGroup
              label="How often do they pay?"
              value={f.cycle}
              onChange={(v) => set('cycle', v)}
              options={CYCLES.map((c) => ({ value: c.key, label: cycleOption(f.tier, c.key) }))}
            />
            {once && (
              <>
                <MeetupPicker meetups={meetups} loadError={meetupsError} value={f.eventIds} onChange={(ids) => set('eventIds', ids)} error={err('eventIds')} />
                <TextField
                  label={optional('Price per meetup (CHF)')}
                  hint={`Empty means the list price, ${chf(fee(f.tier, 'once'))}.`}
                  {...field('pricePerMeetup')}
                  inputMode="numeric"
                  placeholder={listPrice(f.tier)}
                  value={f.pricePerMeetup}
                  onInput={(e) => set('pricePerMeetup', inputValue(e))}
                  class="max-w-xs"
                />
              </>
            )}
            {imported && (
              <div class="grid grid-cols-auto-sm gap-4">
                <TextField
                  label="Started on"
                  type="date"
                  {...field('startedAt')}
                  min="2000-01-01"
                  max={once ? lastMeetup : '2099-12-31'}
                  value={f.startedAt}
                  onInput={(e) => set('startedAt', inputValue(e))}
                />
                {!once && (
                  <TextField
                    label="Last day they paid for"
                    type="date"
                    {...field('paidUntil')}
                    min={isRealDay(f.startedAt) ? f.startedAt : '2000-01-01'}
                    max="2099-12-30"
                    value={f.paidThrough}
                    onInput={(e) => set('paidThrough', inputValue(e))}
                  />
                )}
              </div>
            )}
            <details open={extra} onToggle={(e) => setExtra(e.currentTarget.open)}>
              <summary class="cursor-pointer py-2.5 text-compact font-bold">{f.sendEmail ? 'Add a note or message' : 'Add a note'}</summary>
              <div class="flex flex-col gap-4 pt-2">
                <TextArea label={optional('Note for the board')} {...field('notes')} rows={2} maxLength={4000} value={f.notes} onInput={(e) => set('notes', inputValue(e))} />
                {f.sendEmail && (
                  <TextArea
                    label={optional('Message in the email')}
                    {...field('message')}
                    rows={3}
                    maxLength={2000}
                    value={f.message}
                    onInput={(e) => set('message', inputValue(e))}
                  />
                )}
              </div>
            </details>
            <Checkbox label="Email the contact now" checked={f.sendEmail} onChange={(e) => set('sendEmail', inputChecked(e))} />
            <div class={cardClass('filled', 'md')}>
              <p class="m-0 text-compact font-bold">What happens next</p>
              <p class="m-0 text-compact break-words" aria-live="polite" aria-atomic="true">
                {summary()}
              </p>
            </div>
            {failure && <Notice kind="error">{failure}</Notice>}
            <div class="flex flex-wrap">
              <SubmitButton busy={busy} grow>
                {busy ? 'Saving…' : button()}
              </SubmitButton>
            </div>
          </>
        )}
      </form>
    </section>
  );
}
