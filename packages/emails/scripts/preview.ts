/**
 * Writes every template, with sample props, to a folder for a look in the browser:
 *   pnpm --filter @zurichjs/emails preview [out-dir]
 * Opens nothing and sends nothing.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renderEmail, type TemplateName, type TemplateProps } from '../src/index.ts';

const base = {
  name: 'Ada Lovelace',
  organisationName: null,
  levelName: 'Supporter',
  cycleLabel: 'Yearly',
  feeLabel: 'CHF 250 a year',
  price: 'CHF 250',
  per: 'a year',
  accountUrl: 'https://zurichjs.com/membership/account',
};
const term = { ...base, term: '10th November 2026 to 9th November 2027', certificateNumber: 'ZJS-2026-0001', nextPayment: '10th November 2027' };

const sponsor = {
  companyName: 'Acme AG',
  contactName: 'Grace Hopper',
  tierName: 'Community Builder',
  cycleLabel: 'Quarterly',
  feeLabel: 'CHF 1’400 a quarter',
  price: 'CHF 1’400',
  per: 'a quarter',
  paymentLabel: 'By card',
  meetups: [] as string[],
  accountUrl: 'https://zurichjs.com/partners/account',
  benefits: [
    'Large logo on our site and partner list',
    '2 sponsor slides in rotation at meetups',
    'Social media mentions and shoutouts',
    'Name-drop and recognition at events',
    'Access to post job opportunities',
    'Swag distribution at events',
  ],
};
const once = {
  ...sponsor,
  cycleLabel: 'One-time',
  feeLabel: 'CHF 1’500 for 3 meetups (CHF 500 each)',
  price: 'CHF 1’500',
  per: 'for 3 meetups',
  paymentLabel: 'By card',
  meetups: ['ZurichJS Meetup December, 9th December 2026', 'ZurichJS Meetup January, 13th January 2027', 'ZurichJS Meetup February, 10th February 2027'],
};

const raffleOffer = {
  prize: 'Mechanical keyboard',
  quantity: 2,
  meetupTitle: 'ZurichJS Meetup December',
  meetupDate: '9th December 2026',
  payment: { amount: 'CHF 400.00', processingFee: 'CHF 13.75', total: 'CHF 413.75' },
  termsVersion: '2026-12-01',
  termsUrl: 'https://zurichjs.com/partners/raffle-terms',
  offerUrl: 'https://zurichjs.com/partners/account?raffle=r1',
};

const SAMPLES: { [N in TemplateName]: TemplateProps<N>[] } = {
  'membership-welcome': [term, { ...term, name: 'Grace Hopper', organisationName: 'Acme AG' }],
  'membership-renewed': [{ ...term, term: '10th November 2027 to 9th November 2028', certificateNumber: 'ZJS-2027-0042', nextPayment: '10th November 2028' }],
  'membership-ported': [{ ...term, term: '1st September 2026 to 31st August 2027', certificateNumber: 'ZJS-2026-0007', nextPayment: '1st September 2027' }],
  'membership-manual-payment': [{ ...term, term: '1st May 2027 to 30th April 2028', certificateNumber: 'ZJS-2027-0051', nextPayment: '1st May 2028' }],
  'membership-email-changed': [
    { ...base, previousEmail: 'ada@old.example', newEmail: 'ada@new.example', to: 'next' },
    { ...base, previousEmail: 'ada@old.example', newEmail: 'ada@new.example', to: 'previous' },
  ],
  'membership-invite': [
    { ...base, accountUrl: 'https://zurichjs.com/membership/account?level=supporter&cycle=yearly' },
    {
      ...base,
      name: 'Grace Hopper',
      organisationName: 'Acme AG',
      levelName: 'Basic Member',
      cycleLabel: 'Quarterly',
      feeLabel: 'CHF 50 a quarter',
      price: 'CHF 50',
      per: 'a quarter',
    },
  ],
  'automatic-payment-set-up': [{ ...base, paidThrough: '30th September 2027', firstPayment: '1st October 2027' }],
  'payment-failed': [base],
  'membership-lapsed': [base],
  'resignation-received': [
    { ...base, openDues: false },
    { ...base, openDues: true },
    { ...base, openDues: false, byBoard: true },
  ],
  'resignation-withdrawn': [base],
  'resignation-confirmed': [{ ...base, lastDay: '9th November 2027' }],
  'board-notice': [
    {
      subject: 'Resignation from Ada Lovelace',
      heading: 'Ada Lovelace resigned',
      intro: ['Ada Lovelace resigned on their account page (bylaws Art. 5). The request is with the board.'],
      rows: [
        ['Name', 'Ada Lovelace'],
        ['Membership', 'Supporter, yearly'],
        ['Reason', 'Moving away from Zurich'],
      ],
      message: { label: 'In their words', text: 'Thanks for everything!' },
      button: { label: 'Confirm in the admin area', url: 'https://zurichjs.com/admin/memberships' },
      note: 'You can also confirm with the button in Slack.',
      replyTo: 'Ada Lovelace',
    },
  ],
  'talk-scheduled': [
    {
      speakerName: 'Ada Lovelace',
      talkTitle: 'Signals in practice',
      eventTitle: 'Forms, types and design systems',
      date: 'Wed 18th Nov 2026',
      time: 'Starts 18:30 CET',
      venue: 'Venue AG, Hardstrasse 201, 8005 Zürich',
      eventUrl: 'https://zurichjs.com/events/zurichjs-meetup-november-2026',
      profileUrl: 'https://zurichjs.com/speakers/profile?token=sample-token',
    },
    // Not everything in Sanity yet, and no profile link.
    {
      speakerName: 'Grace Hopper',
      talkTitle: 'Compilers for everyone',
      eventTitle: 'ZurichJS January 2027',
      date: null,
      time: null,
      venue: null,
      eventUrl: 'https://zurichjs.com/events/zurichjs-meetup-january-2027',
      profileUrl: null,
    },
  ],
  'sponsor-invite': [
    { ...sponsor, message: 'Great talking to you at the conference. Here is the Builder package we discussed.' },
    { ...once, message: 'As agreed, CHF 500 per meetup for the next three meetups.', contractOnFile: true },
    { ...sponsor, paymentLabel: 'By bank transfer to ZurichJS', message: null, existingPaidThrough: '31st March 2027' },
    {
      ...once,
      feeLabel: 'CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee)',
      price: 'CHF 1’448',
      per: 'for 2 meetups',
      meetups: once.meetups.slice(0, 2),
      split: { price: 'CHF 1’400', processingFee: 'CHF 48', total: 'CHF 1’448', note: 'The total covers our payment provider’s fee.' },
      message: null,
    },
    { ...sponsor, message: null, access: true, requested: { privacyUrl: 'https://zurichjs.com/policies/privacy-policy#sponsor-contacts' } },
  ],
  'sponsor-agreement': [
    {
      ...sponsor,
      signerName: 'Grace Hopper',
      signerTitle: 'Head of Developer Relations',
      acceptedAt: '18th November 2026, 14:05 (Zurich time)',
      agreementVersion: '18th November 2026',
      agreementUrl: 'https://zurichjs.com/partners/agreement',
    },
  ],
  'sponsor-welcome': [
    { ...sponsor, term: '18th November 2026 to 17th February 2027', nextPayment: '18th February 2027', needsLogo: true },
    { ...once, term: null, nextPayment: null, needsLogo: false },
  ],
  'sponsor-payment-problem': [
    { ...sponsor, problem: 'declined', payUrl: 'https://invoice.stripe.com/i/sample', nextAttempt: '21st November 2026' },
    { ...sponsor, problem: 'confirm', payUrl: 'https://invoice.stripe.com/i/sample', nextAttempt: null },
  ],
  'sponsor-change-request': [
    {
      ...sponsor,
      kind: 'plan',
      newPlan: {
        tierName: 'Community Champion',
        feeLabel: 'CHF 2’100 a quarter',
        applies: 'now (Stripe charges only the difference for this term)',
        benefits: ['XL logo on our site and partner list', 'Branded photos of the event', 'Sponsor slides or video at each meetup', 'Personal shoutout and introduction at events'],
      },
      lastDay: null,
      message: 'As agreed on our call, moving you up for the conference season.',
      url: 'https://zurichjs.com/partners/account?change=champion-quarterly',
    },
    { ...sponsor, kind: 'end', newPlan: null, lastDay: '17th February 2027', message: null, url: 'https://zurichjs.com/partners/account?change=end' },
  ],
  'sponsor-change': [
    { ...sponsor, timing: 'renewal', from: '18th February 2027', previous: 'Community Champion, CHF 2’100 a quarter', manual: false },
    { ...sponsor, timing: 'now', from: null, previous: 'Community Friend, CHF 840 a quarter', manual: false },
  ],
  'sponsor-ending': [{ ...sponsor, lastDay: '17th February 2027', droppedChange: 'Community Friend, CHF 840 a quarter' }],
  'sponsor-resumed': [sponsor],
  'sponsor-ended': [
    { ...sponsor, reason: 'cancelled' },
    { ...once, reason: 'completed' },
    { ...sponsor, reason: 'terminated' },
  ],
  'sponsor-payment-recorded': [{ ...sponsor, paymentLabel: 'By bank transfer to ZurichJS', amount: 'CHF 1’400', paidThrough: '17th May 2027', reference: 'RF18 5390 0754 7034' }],
  'sponsor-raffle-offer': [
    { ...sponsor, ...raffleOffer },
    { ...sponsor, ...raffleOffer, quantity: 1, payment: { amount: 'CHF 400.00', processingFee: null, total: 'CHF 400.00' } },
    { ...sponsor, ...raffleOffer, payment: null },
  ],
  'login-link': [{ url: 'https://zurichjs.com/api/auth/magic-link/verify?token=sample-token&callbackURL=%2Fmembership%2Faccount', validMinutes: 15, firstTime: false }],
};

const out = resolve(process.argv[2] ?? 'email-previews');
mkdirSync(out, { recursive: true });
for (const [name, samples] of Object.entries(SAMPLES) as [TemplateName, TemplateProps<TemplateName>[]][]) {
  samples.forEach((props, i) => {
    const e = renderEmail(name, props);
    writeFileSync(join(out, `${name}-${i + 1}.html`), e.html);
    writeFileSync(join(out, `${name}-${i + 1}.txt`), `Subject: ${e.subject}\n\n${e.text}`);
  });
}
console.log(`Wrote previews to ${out}`);
