/**
 * Member-facing emails. Each template takes typed props and returns blocks;
 * layout.ts renders them. Copy rules (docs/systems/design-system/brand.md): plain, specific, no em dashes.
 * Later phases add their templates here (docs/domains/membership/overview.md, "Emails").
 */
import { render, type Block, type EmailContent, type RenderedEmail } from './layout.ts';
import { RAFFLE_TEMPLATES } from './raffles.ts';
import { SPONSOR_TEMPLATES } from './sponsors.ts';

export interface LoginLinkProps {
  /** The Better Auth sign-in link (expires; see `validMinutes`). */
  url: string;
  /** How long the link works (LINK_SECONDS in apps/web/src/server/auth.ts). */
  validMinutes: number;
  /** True for someone signing in for the first time. */
  firstTime: boolean;
}

function loginLink(p: LoginLinkProps): EmailContent {
  const minutes = `${p.validMinutes} minute${p.validMinutes === 1 ? '' : 's'}`;
  return {
    subject: 'Your ZurichJS sign-in link',
    preheader: `Sign in to your ZurichJS member account. The link works for ${minutes}.`,
    heading: p.firstTime ? 'Welcome to your ZurichJS account' : 'Sign in to ZurichJS',
    blocks: [
      {
        kind: 'p',
        text: p.firstTime
          ? 'You asked to sign in to the ZurichJS member area. Use the button to confirm your email and sign in.'
          : 'Use the button to sign in to the ZurichJS member area.',
      },
      { kind: 'button', label: 'Sign in', url: p.url },
      { kind: 'small', text: `The link works once, for ${minutes}, on the device where you open it.` },
      { kind: 'url', text: 'If the button does not work, copy this link into your browser:', url: p.url },
      { kind: 'small', text: 'Did not ask for this? Ignore this email. Nobody can sign in without the link.' },
    ],
  };
}

/** What every membership email repeats. */
export interface MembershipProps {
  /** The person's name, or the signatory's for an organisation. */
  name: string;
  organisationName: string | null;
  /** "Supporter" */
  levelName: string;
  /** "Yearly" */
  cycleLabel: string;
  /** "CHF 250 a year", from apps/web/src/lib/membership.ts (the same table as the page). */
  feeLabel: string;
  /** The same fee in two parts, for the plan card: "CHF 250" and "a year". */
  price: string;
  per: string;
  /** https://zurichjs.com/membership/account (or the preview's). */
  accountUrl: string;
}

export interface TermProps extends MembershipProps {
  /** "10th November 2026 to 9th November 2027" */
  term: string;
  /** "ZJS-2026-0001" (the certificate is attached). */
  certificateNumber: string;
  /** "10th November 2027": when the next payment is taken automatically (the end of the term). */
  nextPayment: string;
}

const summary = (p: MembershipProps, extra: [string, string][] = []): Block => ({
  kind: 'summary',
  rows: [
    ...(p.organisationName ? ([['Organisation', p.organisationName]] as [string, string][]) : []),
    ['Membership', p.levelName],
    ['Billing', `${p.cycleLabel}, ${p.feeLabel}`],
    ...extra,
  ],
});

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** The plan card of the welcome and renewal emails: level, price, billing, the term and the next payment. */
function planCard(p: TermProps, termLabel: string): Block {
  const cycle = p.cycleLabel === 'Quarterly' ? 'Every 3 months' : p.cycleLabel === 'Yearly' ? 'Once a year' : p.cycleLabel;
  return {
    kind: 'plan',
    title: p.levelName,
    price: p.price,
    per: p.per,
    rows: [
      ...(p.organisationName ? ([['Organisation', p.organisationName]] as [string, string][]) : []),
      ['Billed', `${cycle}, automatically`],
      [termLabel, p.term],
      ['Next payment', p.nextPayment],
    ],
  };
}

function membershipWelcome(p: TermProps): EmailContent {
  return {
    subject: 'Welcome to the Swiss JavaScript Group',
    preheader: `Your ${p.levelName} membership is active. Your certificate ${p.certificateNumber} is attached.`,
    heading: `Welcome, ${firstName(p.name)}`,
    blocks: [
      { kind: 'badge', text: 'Your membership is active' },
      { kind: 'p', text: 'Thank you for supporting ZurichJS. Here is your membership at a glance.' },
      planCard(p, 'Current term'),
      { kind: 'button', label: 'Manage subscription', url: p.accountUrl },
      {
        kind: 'small',
        text: `Your certificate of membership (${p.certificateNumber}) is attached. You get a new one with every payment, and all of them are on your account page.`,
      },
      {
        kind: 'small',
        text: 'On your account page you can change your payment method, or your level or billing. To leave, resign there. The board confirms it, and your membership ends when the paid period ends.',
      },
    ],
  };
}

/**
 * A member who paid manually (cash/bank), added by the board (owner, 11th November 2026): their membership is
 * on the website now, the certificate for the term they paid is attached, and they are asked to set
 * up automatic payment, which charges nothing before the paid term ends (Stripe trial).
 */
function membershipPorted(p: TermProps): EmailContent {
  const cycle = p.cycleLabel === 'Quarterly' ? 'every 3 months' : p.cycleLabel === 'Yearly' ? 'once a year' : p.cycleLabel.toLowerCase();
  return {
    subject: 'Your ZurichJS membership is now online',
    preheader: `Your ${p.levelName} membership is on zurichjs.com, with your certificate attached. Set up automatic payment before ${p.nextPayment}.`,
    heading: `Welcome, ${firstName(p.name)}`,
    blocks: [
      { kind: 'badge', text: 'Your membership is active' },
      {
        kind: 'p',
        text: 'We have moved your membership to zurichjs.com. You paid this term manually (cash or bank transfer), so nothing changes until it ends. Your certificate of membership is attached.',
      },
      {
        kind: 'plan',
        title: p.levelName,
        price: p.price,
        per: p.per,
        rows: [
          ...(p.organisationName ? ([['Organisation', p.organisationName]] as [string, string][]) : []),
          ['This term', `${p.term}, paid manually (cash/bank)`],
          ['From then on', `${p.feeLabel}, ${cycle}, automatically`],
          ['First automatic payment', p.nextPayment],
        ],
      },
      {
        kind: 'p',
        text: `To keep your membership going, set up automatic payment with Stripe. Sign in with this email address, accept the membership terms and add a card. Nothing is charged before ${p.nextPayment}.`,
      },
      { kind: 'button', label: 'Set up automatic payment', url: p.accountUrl },
      {
        kind: 'small',
        text: `Your certificate of membership (${p.certificateNumber}) is also on your account page, with every certificate after it.`,
      },
      { kind: 'small', text: 'Would you rather keep paying manually (cash or bank transfer), or leave? Reply to this email and the board will sort it out with you.' },
    ],
  };
}

/**
 * Someone asked to join and the board invited them from the admin area, with the level and
 * cycle they asked for (owner, 12th November 2026). `accountUrl` carries that choice.
 */
function membershipInvite(p: MembershipProps): EmailContent {
  return {
    subject: 'Your invitation to join ZurichJS',
    preheader: `Finish joining as ${p.levelName}: sign in, accept the membership terms and pay with Stripe.`,
    heading: `Hi ${firstName(p.name)}`,
    blocks: [
      { kind: 'p', text: 'Thank you for asking to join the Swiss JavaScript Group, the association behind ZurichJS. Your membership is ready for you:' },
      {
        kind: 'plan',
        title: p.levelName,
        price: p.price,
        per: p.per,
        rows: [...(p.organisationName ? ([['Organisation', p.organisationName]] as [string, string][]) : []), ['Billing', `${p.cycleLabel}, renewing automatically`]],
      },
      {
        kind: 'p',
        text: 'To join, sign in with this email address, accept the membership terms and pay with Stripe. Your membership starts with the first payment, and your certificate of membership comes by email.',
      },
      { kind: 'button', label: `Join as ${p.levelName}`, url: p.accountUrl },
      { kind: 'small', text: 'You can still change the level or billing before you pay. Questions? Reply to this email.' },
    ],
  };
}

export interface AutomaticPaymentReminderProps extends MembershipProps {
  /** "30th September 2027": the last day they already paid for. */
  paidThrough: string;
  /** "1st October 2027": the first automatic payment. Null when it is taken at once, because the paid term is over or about to be. */
  firstPayment: string | null;
}

/** The board reminds a member who pays by cash or bank transfer to set up automatic payment (owner, 22nd December 2026). */
function automaticPaymentReminder(p: AutomaticPaymentReminderProps): EmailContent {
  const when = p.firstPayment ? `Nothing is charged before ${p.firstPayment}.` : `The first payment of ${p.feeLabel} is taken when you set it up.`;
  return {
    subject: 'Set up automatic payment for your ZurichJS membership',
    preheader: when,
    heading: `Hi ${firstName(p.name)}`,
    blocks: [
      {
        kind: 'p',
        text: 'You pay your membership by cash or bank transfer. With automatic payment it renews by itself, and you get your certificate of membership by email with every payment.',
      },
      {
        kind: 'plan',
        title: p.levelName,
        price: p.price,
        per: p.per,
        rows: [
          ...(p.organisationName ? ([['Organisation', p.organisationName]] as [string, string][]) : []),
          ['Paid until', p.paidThrough],
          ['First automatic payment', p.firstPayment ?? 'When you set it up'],
        ],
      },
      { kind: 'p', text: `Sign in with this email address, accept the membership terms and add a card with Stripe. ${when}` },
      { kind: 'button', label: 'Set up automatic payment', url: p.accountUrl },
      { kind: 'small', text: 'Would you rather keep paying by cash or bank transfer, or leave? Reply to this email and the board will sort it out with you.' },
    ],
  };
}

/** A member who paid manually (cash/bank) switched to automatic payment; nothing is charged until their paid term ends. */
export interface AutomaticPaymentProps extends MembershipProps {
  /** "30th September 2027": the last day they already paid for. */
  paidThrough: string;
  /** "1st October 2027": the first automatic payment. */
  firstPayment: string;
}

function automaticPaymentSetUp(p: AutomaticPaymentProps): EmailContent {
  const cycle = p.cycleLabel === 'Quarterly' ? 'Every 3 months' : p.cycleLabel === 'Yearly' ? 'Once a year' : p.cycleLabel;
  return {
    subject: 'Automatic payment is set up',
    preheader: `Nothing is charged now. Your first automatic payment of ${p.feeLabel} is on ${p.firstPayment}.`,
    heading: `Thank you, ${firstName(p.name)}`,
    blocks: [
      { kind: 'badge', text: 'Automatic payment is on' },
      { kind: 'p', text: `Your membership now renews automatically. Nothing is charged now: the term you paid manually runs until ${p.paidThrough}.` },
      {
        kind: 'plan',
        title: p.levelName,
        price: p.price,
        per: p.per,
        rows: [
          ...(p.organisationName ? ([['Organisation', p.organisationName]] as [string, string][]) : []),
          ['Paid until', p.paidThrough],
          ['First automatic payment', p.firstPayment],
          ['Billed', `${cycle}, automatically`],
        ],
      },
      { kind: 'button', label: 'Manage subscription', url: p.accountUrl },
      {
        kind: 'small',
        text: 'Before that first payment you can still change your level or billing on your account page. You get a new certificate of membership with every payment.',
      },
    ],
  };
}

function membershipRenewed(p: TermProps): EmailContent {
  return {
    subject: 'Your ZurichJS membership is renewed',
    preheader: `Thank you. Your certificate ${p.certificateNumber} for the new term is attached.`,
    heading: `Thank you, ${firstName(p.name)}`,
    blocks: [
      { kind: 'p', text: 'Your membership payment went through and your membership continues.' },
      planCard(p, 'New term'),
      { kind: 'p', text: `Your certificate of membership for this term (${p.certificateNumber}) is attached.` },
      { kind: 'button', label: 'Open your membership', url: p.accountUrl },
    ],
  };
}

function membershipManualPayment(p: TermProps): EmailContent {
  return {
    subject: 'Your ZurichJS membership payment is recorded',
    preheader: `Thank you. Your certificate ${p.certificateNumber} for the new term is attached.`,
    heading: `Thank you, ${firstName(p.name)}`,
    blocks: [
      { kind: 'p', text: 'The board recorded your payment by cash or bank transfer, and your membership continues.' },
      {
        kind: 'plan',
        title: p.levelName,
        price: p.price,
        per: p.per,
        rows: [...(p.organisationName ? ([['Organisation', p.organisationName]] as [string, string][]) : []), ['This term', `${p.term}, paid by cash or bank transfer`]],
      },
      { kind: 'p', text: `Your certificate of membership for this term (${p.certificateNumber}) is attached, and it is on your account page.` },
      { kind: 'button', label: 'Open your account page', url: p.accountUrl },
      { kind: 'small', text: `To pay automatically from the next term, set up automatic payment on your account page. Nothing is charged before ${p.nextPayment}.` },
    ],
  };
}

export interface EmailChangedProps extends MembershipProps {
  previousEmail: string;
  newEmail: string;
  /** Which address this copy goes to. */
  to: 'previous' | 'next';
}

function membershipEmailChanged(p: EmailChangedProps): EmailContent {
  return {
    subject: 'The email of your ZurichJS membership changed',
    preheader: `Your membership now uses ${p.newEmail}.`,
    heading: `Hi ${firstName(p.name)}`,
    blocks: [
      { kind: 'p', text: `The board changed the email of your membership from ${p.previousEmail} to ${p.newEmail}.` },
      summary(p),
      p.to === 'next'
        ? { kind: 'p', text: 'Sign in with this address on your account page to see your membership and certificates.' }
        : { kind: 'p', text: 'This address no longer opens your membership. Sign in with the new one.' },
      ...(p.to === 'next' ? [{ kind: 'button', label: 'Open your account page', url: p.accountUrl } satisfies Block] : []),
      { kind: 'small', text: 'Did not ask for this? Reply to this email and the board will look into it.' },
    ],
  };
}

export interface PaymentFailedProps extends MembershipProps {
  /** Stripe's page for this invoice, where the member can pay it or confirm the payment with their bank. */
  payUrl?: string | null;
  /** The bank asks the member to confirm the payment (3D Secure), rather than declining it. */
  needsConfirmation?: boolean;
  /** "14th November 2026": when Stripe tries again, if it does. */
  nextAttempt?: string | null;
}

function paymentFailed(p: PaymentFailedProps): EmailContent {
  const retry = p.nextAttempt ? `Stripe tries again on ${p.nextAttempt}.` : 'Stripe tries again over the next days.';
  return {
    subject: p.needsConfirmation ? 'Please confirm your ZurichJS membership payment' : 'Your ZurichJS membership payment did not go through',
    preheader: p.needsConfirmation ? 'Your bank asks you to confirm the payment.' : 'Update your payment method to keep your membership.',
    heading: `Hi ${firstName(p.name)}`,
    blocks: [
      p.needsConfirmation
        ? { kind: 'p', text: 'Your bank asks you to confirm your membership payment before it goes through.' }
        : { kind: 'error', text: 'Your last membership payment did not go through.' },
      summary(p),
      p.needsConfirmation
        ? { kind: 'p', text: 'Open the payment page and confirm the payment with your bank.' }
        : { kind: 'p', text: `${retry} To keep your membership, pay the open invoice now or update your payment method on your account page.` },
      ...((p.payUrl
        ? [
            { kind: 'button', label: p.needsConfirmation ? 'Confirm the payment' : 'Pay the open invoice', url: p.payUrl },
            { kind: 'url', text: 'To change your card, open your account page:', url: p.accountUrl },
          ]
        : [{ kind: 'button', label: 'Update payment method', url: p.accountUrl }]) satisfies Block[]),
    ],
  };
}

function membershipLapsed(p: MembershipProps): EmailContent {
  return {
    subject: 'Your ZurichJS membership has ended',
    preheader: 'We could not collect your membership payment.',
    heading: `Hi ${firstName(p.name)}`,
    blocks: [
      { kind: 'p', text: 'We could not collect your membership payment, so your membership has ended. Nothing more is charged.' },
      summary(p),
      { kind: 'p', text: 'You are welcome to join again at any time on your account page.' },
      { kind: 'button', label: 'Join again', url: p.accountUrl },
      { kind: 'small', text: 'Think this is a mistake? Reply to this email and the board will look into it.' },
    ],
  };
}

export interface ResignationProps extends MembershipProps {
  /** Dues still open (bylaws Art. 5: the resignation waits until they are paid). */
  openDues: boolean;
  /** The board recorded it for the member (they resigned to the board directly). */
  byBoard?: boolean;
}

function resignationReceived(p: ResignationProps): EmailContent {
  return {
    subject: 'We received your resignation',
    preheader: 'A copy for your records. Your request is with the board.',
    heading: `Hi ${firstName(p.name)}`,
    blocks: [
      {
        kind: 'p',
        text: p.byBoard
          ? 'The board recorded your resignation from the Swiss JavaScript Group. This email is your written copy (bylaws Art. 5).'
          : 'You resigned from the Swiss JavaScript Group on your account page. This email is your written copy (bylaws Art. 5).',
      },
      summary(p),
      { kind: 'p', text: 'Your request is with the board, and they typically get back to you within 72 hours.' },
      p.openDues
        ? { kind: 'error', text: 'A membership payment is still open. Under the bylaws the resignation takes effect once it is paid.' }
        : { kind: 'p', text: 'You stay a member until the end of the period you already paid for. After that, you will not be charged again.' },
      { kind: 'button', label: 'Open your membership', url: p.accountUrl },
      { kind: 'small', text: 'Changed your mind? You can resubscribe on your account page until your membership ends.' },
    ],
  };
}

function resignationWithdrawn(p: MembershipProps): EmailContent {
  return {
    subject: 'You are resubscribed to ZurichJS',
    preheader: 'Your resignation is withdrawn. Your membership continues as before.',
    heading: `Welcome back, ${firstName(p.name)}`,
    blocks: [
      { kind: 'badge', text: 'You are resubscribed' },
      { kind: 'p', text: 'Your resignation is withdrawn. Your membership continues and renews as before.' },
      summary(p),
      { kind: 'button', label: 'Manage subscription', url: p.accountUrl },
      { kind: 'small', text: 'Did not do this? Reply to this email and the board will look into it.' },
    ],
  };
}

export interface ResignationConfirmedProps extends MembershipProps {
  /** "9th November 2027": the last day of the paid period. */
  lastDay: string | null;
}

function resignationConfirmed(p: ResignationConfirmedProps): EmailContent {
  return {
    subject: 'Your resignation is confirmed',
    preheader: p.lastDay ? `Your membership ends on ${p.lastDay}.` : 'Your membership has ended.',
    heading: `Goodbye for now, ${firstName(p.name)}`,
    blocks: [
      {
        kind: 'p',
        text: p.lastDay
          ? `The board confirmed your resignation. Your membership ends on ${p.lastDay}, and nothing more is charged.`
          : 'The board confirmed your resignation, and nothing more is charged.',
      },
      { kind: 'p', text: 'Thank you for supporting ZurichJS. Every meetup stays free and open to everyone, so we hope to see you at the next one.' },
      { kind: 'button', label: 'See upcoming meetups', url: new URL('/events', p.accountUrl).toString() },
    ],
  };
}

/** An email to the organisers (FORMS_TO, hello@zurichjs.com): a form, a resignation, a resubscription. */
export interface BoardNoticeProps {
  subject: string;
  heading: string;
  /** Paragraphs before the details. */
  intro?: string[];
  /** The details, as label and value. */
  rows?: [string, string][];
  /** Longer free text the person wrote (a message, an abstract), shown in full after the details. */
  message?: { label: string; text: string };
  button?: { label: string; url: string };
  /** Grey small print after the button. */
  note?: string;
  /** Who replies reach, for the footer ("Replies go to Ada Lovelace."). */
  replyTo?: string;
}

function boardNotice(p: BoardNoticeProps): EmailContent {
  return {
    subject: p.subject,
    preheader: p.intro?.[0] ?? p.heading,
    heading: p.heading,
    blocks: [
      ...(p.intro ?? []).map((text): Block => ({ kind: 'p', text })),
      ...(p.rows?.length ? [{ kind: 'summary', rows: p.rows } satisfies Block] : []),
      ...(p.message
        ? ([
            { kind: 'p', text: `${p.message.label}:` },
            { kind: 'p', text: p.message.text },
          ] satisfies Block[])
        : []),
      ...(p.button ? [{ kind: 'button', label: p.button.label, url: p.button.url } satisfies Block] : []),
      ...(p.note ? [{ kind: 'small', text: p.note } satisfies Block] : []),
    ],
    footer: `Sent by the zurichjs.com website to the organisers.${p.replyTo ? ` Reply to answer ${p.replyTo} directly.` : ''}`,
  };
}

/** Free-text label lines ("Message: …") longer than this become the message block, not a detail row. */
const LONG = 120;

/**
 * A board notice from the plain text the forms already build ("Name: Ada\nEmail: …\nMessage: …"):
 * "Label: value" lines become detail rows, a long one becomes the message, other lines paragraphs.
 */
export function boardNoticeFromText(subject: string, text: string, replyTo?: string): BoardNoticeProps {
  const intro: string[] = [];
  const rows: [string, string][] = [];
  let message: BoardNoticeProps['message'];
  let last: 'row' | 'message' | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([A-Z][\w ()/'’-]{0,40}):\s+(.*)$/.exec(line);
    if (m) {
      if ((m[2]!.length > LONG || /^(message|abstract|bio|notes?)$/i.test(m[1]!)) && !message) {
        message = { label: m[1]!, text: m[2]! };
        last = 'message';
      } else {
        rows.push([m[1]!, m[2]!]);
        last = 'row';
      }
    } else if (last === 'message') message!.text += `\n${line}`;
    else if (last === 'row') rows.at(-1)![1] += ` ${line}`;
    else intro.push(line);
  }
  return { subject, heading: subject, intro, rows, ...(message ? { message } : {}), ...(replyTo ? { replyTo: replyTo.replace(/\s*<[^>]+>$/, '') } : {}) };
}

/**
 * To a speaker whose talk proposal is on a meetup (packages/agent/src/speaker-email.ts). Every fact
 * comes from Sanity; a missing date, time or venue is null, and the email says the details follow.
 */
export interface TalkScheduledProps {
  speakerName: string;
  talkTitle: string;
  eventTitle: string;
  /** "Wed 18th Nov 2026", or null when not set. */
  date: string | null;
  /** "Doors 18:00 CET" or "Starts 18:30 CET", or null when not set. */
  time: string | null;
  /** "Venue AG, Hardstrasse 201, 8005 Zürich", or null when not set. */
  venue: string | null;
  /** The event page on zurichjs.com. */
  eventUrl: string;
  /** The speaker's private profile page (works 30 days), or null when it cannot be made here. */
  profileUrl: string | null;
}

function talkScheduled(p: TalkScheduledProps): EmailContent {
  const rows: [string, string][] = [
    ['Talk', p.talkTitle],
    ['Meetup', p.eventTitle],
    ...(p.date ? ([['Date', p.date]] as [string, string][]) : []),
    ...(p.time ? ([['Time', p.time]] as [string, string][]) : []),
    ...(p.venue ? ([['Venue', p.venue]] as [string, string][]) : []),
  ];
  return {
    subject: `Your talk is on ${p.eventTitle}`,
    preheader: `“${p.talkTitle}” is on the programme${p.date ? ` on ${p.date}` : ''}.`,
    heading: `Hi ${firstName(p.speakerName)}`,
    blocks: [
      { kind: 'p', text: `Good news: your talk “${p.talkTitle}” is on ${p.eventTitle}.` },
      { kind: 'summary', rows },
      ...(!p.date || !p.time || !p.venue ? [{ kind: 'p', text: "We'll confirm the details soon." } satisfies Block] : []),
      { kind: 'button', label: 'See the event page', url: p.eventUrl },
      ...(p.profileUrl
        ? [{ kind: 'url', text: 'Please check your bio and photo on your private speaker page (the link works for 30 days):', url: p.profileUrl } satisfies Block]
        : []),
      { kind: 'p', text: 'Any questions? Reply to this email and the organisers will get back to you.' },
    ],
  };
}

const TEMPLATES = {
  'login-link': loginLink,
  'membership-welcome': membershipWelcome,
  'membership-renewed': membershipRenewed,
  'membership-ported': membershipPorted,
  'membership-manual-payment': membershipManualPayment,
  'membership-email-changed': membershipEmailChanged,
  'membership-invite': membershipInvite,
  'automatic-payment-reminder': automaticPaymentReminder,
  'automatic-payment-set-up': automaticPaymentSetUp,
  'payment-failed': paymentFailed,
  'membership-lapsed': membershipLapsed,
  'resignation-received': resignationReceived,
  'resignation-confirmed': resignationConfirmed,
  'resignation-withdrawn': resignationWithdrawn,
  'board-notice': boardNotice,
  'talk-scheduled': talkScheduled,
  ...SPONSOR_TEMPLATES,
  ...RAFFLE_TEMPLATES,
} satisfies Record<string, (p: never) => EmailContent>;

export type TemplateName = keyof typeof TEMPLATES;
export type TemplateProps<N extends TemplateName> = Parameters<(typeof TEMPLATES)[N]>[0];

export const TEMPLATE_NAMES = Object.keys(TEMPLATES) as TemplateName[];

export function renderEmail<N extends TemplateName>(name: N, props: TemplateProps<N>): RenderedEmail {
  return render((TEMPLATES[name] as (p: TemplateProps<N>) => EmailContent)(props));
}
