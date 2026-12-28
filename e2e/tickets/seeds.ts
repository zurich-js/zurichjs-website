/** The events of the fake Sane the ticket suite builds against. The clock is the e2e suite's: 1 November 2026, noon. */
import type { EventSeed } from '../fixtures/fake-sane.ts';

export const NOW = '2026-11-01T12:00:00+01:00';
export const SITE_PORT = 4331;
export const SANE_PORT = 4332;

/** What each project changes for good has an event of its own, because they run side by side. */
const each = (seed: EventSeed): EventSeed[] => ['mobile', 'desktop'].map((p) => ({ ...seed, slug: `${seed.slug}-${p}` }));

export const SEEDS: EventSeed[] = [
  // The evening of the sample content's next meetup, so its page takes tickets here.
  {
    slug: 'forms-and-types',
    title: 'Forms and types',
    startsAt: '2026-11-18T17:30:00.000Z',
    friendsAllowed: 2,
    questions: [{ label: 'What do you eat?', kind: 'choice', options: ['Everything', 'Vegetarian', 'Vegan'], required: true }],
    types: [{ seats: 500 }],
  },
  ...each({ slug: 'last-seat', title: 'The last seat', startsAt: '2026-12-02T17:30:00.000Z', types: [{ seats: 1 }], waitingListMode: 'timed' }),
  { slug: 'members-evening', title: 'Members evening', startsAt: '2026-12-09T17:30:00.000Z', needsAccount: true },
  { slug: 'hooks-in-depth', title: 'Hooks in depth', kind: 'workshop', startsAt: '2026-12-12T09:00:00.000Z', types: [{ name: 'Seat', price: '4950', seats: 200 }] },
];
