/**
 * Adding a sponsor (/admin/sponsors?add=new|invite|import). The first question decides the rest:
 * a company that will pay online is invited (they sign and pay by card), one that already paid by
 * bank transfer is recorded as running. Their partner is found by the company name, and a summary
 * says what happens before anything is sent. A partner that has a sponsorship already gets a second one
 * only on purpose. A company whose paid time is over is not added as running: it becomes a past sponsor,
 * without a sponsorship or an email. What is typed is kept as a draft (admin-drafts.ts). Opens the new sponsor when it is saved.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Checkbox, ChipGroup, SelectField, TextArea, TextField } from '@zurichjs/design/islands/Field';
import { Heading } from '@zurichjs/design/islands/Heading';
import { cardClass, optionClass, optionInput } from '@zurichjs/design/recipes';
import { CYCLES, PARTNER_ID, TIERS, bundleLabel, chf, fee, feeLabel, partnerIdFor, tierInfo, type Cycle, type Tier } from '@zurichjs/sponsorship';
import { longDate } from '../../../server/dates.ts';
import { isEmail } from '../../../server/http.ts';
import { CHECK_DAY, PAID_BEFORE_START, PAID_OVER, STARTS_LATER, isRealDay } from '../../../server/sponsor-input.ts';
import type { AdminSponsorView } from '../../../server/sponsor.ts';
import type { PartnerView } from '../../../server/partner-admin.ts';
import { ADD_AGAIN, isUnknown, post } from '../admin-api.ts';
import { clearDraft, forget, same, useDraft } from '../admin-drafts.ts';
import { ChoiceGroup, SubmitButton, TextButton, optional, useFocusFirstError, useSubmitOnce } from '../forms/shared.tsx';
import { FeePayerField, priceBody, priceOf, useFeeGate, type FeePayer } from './fees.tsx';
import {
  BASE,
  MeetupPicker,
  Notice,
  PARTNERS,
  Restored,
  STATUS_LABEL,
  dayAfter,
  focusHeading,
  francs,
  inputChecked,
  inputValue,
  listPrice,
  offered,
  partnerOption,
  partnersNamed,
  today,
  useMeetups,
  usePartners,
} from './shared.tsx';

type Mode = 'invite' | 'import';
/** `new` is the first question, not answered yet. */
export type AddMode = Mode | 'new';
/** The partner the form was opened for. */
export type AddFor = { partner: string; company: string };

/**
 * The partner the sponsorship gets: one we have, one chosen before while the list is not there, a new
 * one, one to choose first, or one chosen later.
 */
type Partner = { kind: 'use'; partner: PartnerView } | { kind: 'chosen'; id: string } | { kind: 'new' } | { kind: 'ask' } | { kind: 'later' };

const FIELDS = ['companyName', 'contactName', 'contactEmail', 'partnerId', 'tier', 'cycle', 'eventIds', 'pricePerMeetup', 'startedAt', 'paidUntil', 'notes', 'message'];
const cycleOption = (tier: Tier | '', c: Cycle) => {
  const { label } = CYCLES.find((x) => x.key === c)!;
  return c === 'once' ? 'Once, for chosen meetups' : tier ? `${label}, ${feeLabel(tier, c)}` : label;
};

const EMPTY = {
  companyName: '',
  contactName: '',
  contactEmail: '',
  tier: '' as Tier | '',
  cycle: '' as Cycle | '',
  eventIds: [] as string[],
  pricePerMeetup: '',
  feePayer: 'absorb' as FeePayer,
  partnerId: '',
  /** The partner a second sponsorship is meant for. */
  another: '',
  startedAt: '',
  paidThrough: '',
  sendEmail: true,
  message: '',
  notes: '',
};

export function AddSponsor({
  mode,
  addFor,
  focus,
  onMode,
  onBack,
  onAdded,
  onOpen,
  onSignedOut,
}: {
  mode: AddMode;
  addFor: AddFor | undefined;
  focus: boolean;
  onMode: (m: AddMode) => void;
  onBack: () => void;
  onAdded: (id: string, notice: string) => void;
  onOpen: (id: string) => void;
  onSignedOut: () => void;
}) {
  const draft = addFor ? `add-sponsor-${addFor.partner}` : 'add-sponsor';
  const { f, setF, restored, restart } = useDraft(draft, addFor ? { ...EMPTY, companyName: addFor.company, partnerId: addFor.partner } : EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState('');
  const [taken, setTaken] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [extra, setExtra] = useState(false);
  /** What was sent last without a clear answer: it may be saved, so it can be sent again. */
  const [unsure, setUnsure] = useState<typeof f | null>(null);
  const { busy, run } = useSubmitOnce();
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(form);
  const imported = mode === 'import';
  const once = f.cycle === 'once';
  const { meetups, error: meetupsError } = useMeetups(once, onSignedOut);
  const { partners, open, retry } = usePartners(true, onSignedOut);
  const [asked, setAsked] = useState(0);
  const gate = useFeeGate(onSignedOut, asked);

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    const field = k === 'paidThrough' ? 'paidUntil' : k === 'feePayer' ? 'pricePerMeetup' : k;
    setErrors(({ [field]: _gone, ...rest }) => rest);
    if (k === 'contactEmail') setTaken(undefined);
  };

  const leaveTo = (id: string) => {
    clearDraft(draft);
    onOpen(id);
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
    : f.partnerId && !Array.isArray(partners)
      ? { kind: 'chosen', id: f.partnerId }
      : named.length === 1
        ? { kind: 'use', partner: named[0]! }
        : { kind: named.length ? 'ask' : canMake ? 'new' : 'later' };
  // Refused as new because it exists: once it is found, there is nothing left to choose.
  const using = partner.kind === 'use' ? partner.partner.id : null;
  useEffect(() => {
    if (using) setErrors(({ partnerId: _gone, ...rest }) => rest);
  }, [using]);
  const running = using ? open[using] : undefined;
  const chooser = choosing || partner.kind === 'ask';

  const partnerText = () => {
    if (partner.kind === 'chosen') return 'We’ll use the partner you chose.';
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
  const covered = once ? (meetups ?? []).filter((m) => f.eventIds.includes(m.id)) : [];
  // A bank transfer has no card fee. Without a tier the amount alone is checked.
  const priced = priceOf({ gate, payer: imported || !f.tier ? 'absorb' : f.feePayer, tier: f.tier || 'supporter', amount: price, meetups: covered.length });
  const priceError = once && 'error' in priced ? priced : null;
  const agreed = once && 'price' in priced ? priced.price : null;
  const lastMeetup = covered
    .map((m) => m.date)
    .sort()
    .at(-1);
  // The last day, or the last meetup, has passed. Sent before without a clear answer, it may be saved: sending it again finds it.
  const lastPaid = once ? lastMeetup : isRealDay(f.paidThrough) ? f.paidThrough : undefined;
  const over = imported && !!lastPaid && lastPaid < today() && !same(f, unsure) && PAID_OVER;
  // As they are typed; a half-typed date says nothing until the form is sent.
  const live: Record<string, string | false | undefined> = {
    pricePerMeetup: !priceError?.wait && priceError?.error,
    eventIds: once && over,
    paidUntil: !once && ((imported && isRealDay(f.startedAt) && isRealDay(f.paidThrough) && f.paidThrough < f.startedAt && PAID_BEFORE_START) || over),
    startedAt: imported && isRealDay(f.startedAt) && f.startedAt > today() && STARTS_LATER,
  };
  const err = (field: string) => live[field] || errors[field];
  const isOver = imported && err(once ? 'eventIds' : 'paidUntil') === PAID_OVER;
  // A one-time sponsorship that is over has no meetup left to choose. Never offered beside one that waits or runs.
  const offerPast = !running && (isOver || (imported && once && !covered.length));
  const field = (name: string) => ({ name, invalid: !!err(name), error: err(name) || (name in live ? '' : undefined) });

  const missing = (): Record<string, string> => ({
    ...(company ? {} : { companyName: 'Add the company.' }),
    ...(contact ? {} : { contactName: 'Add the contact’s name.' }),
    ...(isEmail(email) ? {} : { contactEmail: email ? 'Check this email.' : 'Add the contact’s email.' }),
    ...(partner.kind === 'ask' ? { partnerId: 'Choose a partner.' } : {}),
    ...(running && f.another !== using ? { partnerId: 'Open their sponsorship, or say you want another one.' } : {}),
    ...(f.tier ? {} : { tier: 'Choose a tier.' }),
    ...(f.cycle ? {} : { cycle: 'Choose how often they pay.' }),
    ...(once && !covered.length ? { eventIds: 'Choose at least one meetup.' } : {}),
    ...(priceError?.wait ? { pricePerMeetup: priceError.error } : {}),
    ...(imported && !isRealDay(f.startedAt) ? { startedAt: f.startedAt ? CHECK_DAY : 'Add the day it started.' } : {}),
    ...(imported && !once && !isRealDay(f.paidThrough) ? { paidUntil: f.paidThrough ? CHECK_DAY : 'Add the last day they paid for.' } : {}),
  });

  /* ---------------------------------------------------------------- what happens */

  const summary = () => {
    if (isOver) return running ? 'Their paid time is over, so nothing is added.' : 'Their paid time is over. Add them as a past sponsor: no sponsorship, and nobody is emailed.';
    const needs = { ...missing(), ...Object.fromEntries(Object.entries(live).filter(([, v]) => v)) };
    const LABEL: Record<string, string> = {
      companyName: 'company',
      contactName: 'contact name',
      contactEmail: 'contact email',
      partnerId: running ? 'whether to add another sponsorship' : 'partner',
      tier: 'tier',
      cycle: 'how often they pay',
      eventIds: 'meetups',
      pricePerMeetup: 'price',
      startedAt: 'start date',
      paidUntil: 'last day paid',
    };
    const open = FIELDS.filter((k) => k in needs).map((k) => LABEL[k]);
    if (open.length || !f.tier || !f.cycle) return `Still needed: ${open.join(', ')}.`;
    const tier = tierInfo(f.tier).name;
    const pays = once ? bundleLabel(f.tier, covered.length, agreed?.pricePerMeetup ?? price, agreed?.netPerMeetup) : feeLabel(f.tier, f.cycle);
    const site =
      partner.kind === 'use'
        ? partner.partner.delisted
          ? `${partner.partner.name} stays hidden on the site.`
          : `The site shows them as ${partner.partner.name}.`
        : partner.kind === 'chosen'
          ? 'The site shows them as the partner you chose.'
          : partner.kind === 'new'
            ? `The site shows them as ${company}, a new partner. Add their logo under Partners.`
            : 'You choose their partner later.';
    return [
      f.sendEmail ? `${contact} gets an email at ${email}.` : 'Nobody gets an email. You can send it later.',
      imported
        ? `${company} is a ${tier} from now on: ${pays}, paid through ${longDate(lastPaid!)}.`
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
    // Nothing to choose when only a second sponsorship has to be meant.
    if (found.partnerId && !running) setChoosing(true);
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
        ...(agreed?.netPerMeetup ? priceBody(agreed, price) : { pricePerMeetup: once ? price : undefined }),
        startedAt: imported ? f.startedAt : undefined,
        paidUntil: imported && !once ? dayAfter(f.paidThrough) : undefined,
        message: f.sendEmail && f.message ? f.message : undefined,
        ...(partner.kind === 'chosen'
          ? { partnerId: partner.id }
          : partner.kind === 'use'
            ? { partnerId: partner.partner.id, ...(f.another === using ? { another: true } : {}) }
            : partner.kind === 'new'
              ? { newPartner: true }
              : {}),
        notes: f.notes || undefined,
        sendEmail: f.sendEmail,
      });
      if (status === 401) return onSignedOut();
      if (status === 200 && body.sponsor) {
        const sent = f.sendEmail ? (body.emailed ? ` ${contact} was emailed.` : ' The email was not sent. Send it again from Contacts.') : ' Nobody was emailed.';
        clearDraft(draft);
        // What was saved, not what was typed: an older server saves the price without the fee.
        const at = agreed?.netPerMeetup ? ` ${body.sponsor.feeLabel}.` : '';
        return onAdded(body.sponsor.id, `${body.sponsor.companyName} ${imported ? 'added' : 'invited'}.${at}${sent}`);
      }
      if (body.field === 'contactEmail') setTaken(body.sponsorId);
      if (body.field && FIELDS.includes(body.field)) {
        // Someone may have added this partner, or a sponsorship of theirs, meanwhile: look again, so it is found.
        if (body.field === 'partnerId') retry();
        // The fee settings may have changed: read them again, so the price shown is the one that can be saved.
        if (body.field === 'pricePerMeetup') setAsked((n) => n + 1);
        return refuse({ [body.field]: body.error ?? 'Check this.' });
      }
      // The same contact is never added twice: a second try finds what the first one saved.
      if (isUnknown(status, body)) setUnsure(f);
      setFailure(isUnknown(status, body) ? ADD_AGAIN : (body.error ?? 'This did not work. Try again.'));
    });
  };

  /** Their partner, or a new one, as a past sponsor. Nothing is added as a sponsorship and nobody is emailed. */
  const addPast = () =>
    run(async () => {
      setFailure('');
      if (!company) return refuse({ companyName: 'Add the company.' });
      if (partner.kind === 'ask') return refuse({ partnerId: 'Choose a partner.' });
      const { status, body } = await post<{ partner?: PartnerView; outcome?: string }>(PARTNERS, {
        pastSponsor: true,
        name: company,
        ...(partner.kind === 'use' ? { partnerId: partner.partner.id } : partner.kind === 'chosen' ? { partnerId: partner.id } : {}),
      });
      if (status === 401) return onSignedOut();
      if (status === 200 && body.partner) {
        forget(draft);
        return window.location.assign(`/admin/partners?id=${encodeURIComponent(body.partner.id)}`);
      }
      const field = body.field === 'name' ? 'companyName' : body.field;
      if (field && FIELDS.includes(field)) return refuse({ [field]: body.error ?? 'Check this.' });
      setFailure(isUnknown(status, body) ? ADD_AGAIN : (body.error ?? 'This did not work. Try again.'));
    });

  return (
    <section aria-labelledby="h-add" class="flex flex-col gap-6">
      <div class="flex flex-col items-start gap-4">
        <TextButton onClick={onBack}>Back to sponsors</TextButton>
        <Heading id="h-add" size="subsection" focus={heading} class="scroll-mt-header">
          Add a sponsor
        </Heading>
      </div>
      <form ref={form} class={cardClass('outline', 'lg')} noValidate onSubmit={submit}>
        {restored && <Restored onRestart={restart} />}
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
              <TextButton class="self-start" onClick={() => leaveTo(taken)}>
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
                    {...(running ? { name: 'partnerId' } : field('partnerId'))}
                    class="w-full max-w-form"
                    value={partner.kind === 'use' ? partner.partner.id : ''}
                    onChange={(e) => set('partnerId', inputValue(e))}
                  >
                    {named.length !== 1 && (
                      <option value="">{partner.kind === 'ask' || named.length ? 'Choose a partner' : canMake ? `New partner: ${company}` : 'Choose later'}</option>
                    )}
                    {offered(list, using ?? '').map(partnerOption)}
                  </SelectField>
                )}
              </div>
            )}
            {running && using && (
              <ChoiceGroup legend={`${running.companyName} already has a sponsorship`} hint={`${STATUS_LABEL[running.status]}.`} error={err('partnerId')}>
                <div class="flex flex-col items-start gap-3">
                  <TextButton onClick={() => leaveTo(running.id)}>Open their sponsorship</TextButton>
                  <label class={optionClass(!!err('partnerId'))}>
                    <input
                      type="checkbox"
                      name="another"
                      checked={f.another === using}
                      aria-invalid={!!err('partnerId') || undefined}
                      onChange={(e) => {
                        set('another', inputChecked(e) ? using : '');
                        setErrors(({ partnerId: _gone, ...rest }) => rest);
                      }}
                      class={optionInput}
                    />
                    <span>Add another one</span>
                  </label>
                </div>
              </ChoiceGroup>
            )}
            <Choices legend="Tier" name="tier" error={err('tier')} value={f.tier} onChange={(v) => set('tier', v)} options={TIERS.map((t) => ({ value: t.key, label: t.name }))} />
            <Choices
              legend="How often do they pay?"
              name="cycle"
              error={err('cycle')}
              value={f.cycle}
              onChange={(v) => set('cycle', v)}
              options={CYCLES.map((c) => ({ value: c.key, label: cycleOption(f.tier, c.key) }))}
            />
            {once && (
              <>
                <MeetupPicker
                  meetups={meetups}
                  loadError={meetupsError}
                  value={f.eventIds}
                  onChange={(ids) => set('eventIds', ids)}
                  error={err('eventIds') || undefined}
                  hint={imported && 'Only meetups still to come. If theirs are over, add them as a past sponsor below.'}
                />
                <TextField
                  label={optional(imported ? 'Price per meetup (CHF)' : 'Amount per meetup (CHF)')}
                  hint={f.tier ? `Empty means the list price, ${chf(fee(f.tier, 'once'))}.` : 'Empty means the list price.'}
                  {...field('pricePerMeetup')}
                  inputMode="numeric"
                  placeholder={f.tier ? listPrice(f.tier) : undefined}
                  value={f.pricePerMeetup}
                  onInput={(e) => set('pricePerMeetup', inputValue(e))}
                  class="max-w-xs"
                />
                {!imported && (
                  <FeePayerField
                    gate={gate}
                    payer={f.feePayer}
                    tier={f.tier}
                    amount={price}
                    meetups={covered.length}
                    onChange={(v) => set('feePayer', v)}
                    onRetry={() => {
                      setAsked((n) => n + 1);
                      setErrors(({ pricePerMeetup: _gone, ...rest }) => rest);
                    }}
                  />
                )}
              </>
            )}
            {imported && (
              <div class="grid grid-cols-auto-sm gap-4">
                <TextField
                  label="Started on"
                  type="date"
                  {...field('startedAt')}
                  min="2000-01-01"
                  max={today()}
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
            {!isOver && (
              <>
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
              </>
            )}
            <div class={cardClass('filled', 'md')}>
              <p class="m-0 text-compact font-bold">What happens next</p>
              <p class="m-0 text-compact break-words" aria-live="polite" aria-atomic="true">
                {summary()}
              </p>
              {offerPast && !isOver && (
                <div class="flex flex-wrap">
                  <Button variant="secondary" grow disabled={busy} onClick={() => void addPast()}>
                    Add as a past sponsor
                  </Button>
                </div>
              )}
            </div>
            {failure && <Notice kind="error">{failure}</Notice>}
            <div class="flex flex-wrap">
              {!isOver ? (
                <SubmitButton busy={busy} grow>
                  {busy ? 'Saving…' : button()}
                </SubmitButton>
              ) : (
                offerPast && (
                  <Button grow disabled={busy} onClick={() => void addPast()}>
                    {busy ? 'Saving…' : 'Add as a past sponsor'}
                  </Button>
                )
              )}
            </div>
          </>
        )}
      </form>
    </section>
  );
}

/** One choice, with nothing chosen for the reader. */
function Choices<T extends string>({
  legend,
  name,
  error,
  value,
  onChange,
  options,
}: {
  legend: string;
  name: string;
  error: string | undefined;
  value: T | '';
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <ChoiceGroup legend={legend} radio error={error} class="flex flex-wrap gap-2">
      {options.map((o) => (
        <label key={o.value} class={optionClass(!!error)}>
          <input type="radio" name={name} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} class={optionInput} />
          {o.label}
        </label>
      ))}
    </ChoiceGroup>
  );
}
