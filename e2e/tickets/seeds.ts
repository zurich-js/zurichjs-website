/** The events of the fake Sane the ticket suite builds against. The clock is the e2e suite's: 1 November 2026, noon. */
import type { EventSeed } from '../fixtures/fake-sane.ts';

export const NOW = '2026-11-01T12:00:00+01:00';
/** Another checkout can run the suite at the same time on ports of its own. */
export const SITE_PORT = Number(process.env.TICKETS_E2E_PORT ?? 4331);
export const SANE_PORT = SITE_PORT + 1;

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
  ...each({ slug: 'last-place', title: 'The last place', kind: 'workshop', startsAt: '2026-12-14T09:00:00.000Z', types: [{ name: 'Seat', price: '4950', seats: 1 }] }),
  // Only on Sane, and over: its address leads to Sane. More of them than one answer lists.
  ...Array.from({ length: 12 }, (_, i) => ({
    slug: `old-evening-${i + 1}`,
    title: `Old evening ${i + 1}`,
    startsAt: `2025-${String(12 - i).padStart(2, '0')}-02T17:30:00.000Z`,
    past: true,
  })),
  // What an organiser can type into Sane.
  { slug: 'script-evening', title: 'Script </script><script>window.hacked = true</script>', startsAt: '2026-12-16T17:30:00.000Z' },
  { slug: 'hooks-in-depth', title: 'Hooks in depth', kind: 'workshop', startsAt: '2026-12-12T09:00:00.000Z', types: [{ name: 'Seat', price: '4950', seats: 200 }] },
];
