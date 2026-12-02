---
type: Reference
title: Content sources
description: Where the community timeline, team, partner list, membership and donation facts come from, and the items organisers still have to confirm.
tags: [content, sources, confirm-list]
timestamp: '2026-11-25T00:00:00Z'
---

# Content sources

The community page's timeline and team (`packages/content/src/community.ts`), the partner list seeded into Sanity (`apps/studio/scripts/seed-partners.ts`) and the sponsor roles come from the sources below. Each item in the code names its source.

**The first pass (1st and 2nd November 2026) had no network access** to zurichjs.com, conf.zurichjs.com, Sanity or ImageKit, so nothing from it was checked against the live sites. Organisers: confirm the items marked **confirm** before launch.

## Sources

| Key            | Source                                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| old-about      | The production site's `/about` page: `zurichjs-website` `origin/main`, `src/pages/about.tsx` (team bios, social links, milestones to January 2026).                                        |
| old-today      | The production site's `/today` sponsors: `origin/main` `src/data/index.ts`, `getTodaysSponsors` (the September 2026 warm-up).                                                              |
| old-partners   | The production site's partner list: `origin/main` `src/data/index.ts`, `getPartners`, with logos from `public/images/partners`.                                                            |
| old-previous   | The production `/partnerships` page, "Previous Partners and Sponsors": `origin/main` `src/pages/partnerships.tsx` (Voxxed Days Zurich, Stripe, DotJS, React Paris, Dynatrace; logos only). |
| old-tiers      | The production `/partnerships` page, `partnershipTiers`: tiers, prices, billing options, benefits, the prospectus email.                                                                   |
| old-stats      | The production `/partnerships` page, "The Numbers Speak" (added 26 October 2025).                                                                                                          |
| conf-about     | conf.zurichjs.com about page: `zurichjs-conf` `src/data/about-us.ts` (conference team, 14 volunteers).                                                                                     |
| conf-blog      | "How ZurichJS got here", conf.zurichjs.com blog, 26 June 2026: `zurichjs-conf` `src/content/blog/how-zurichjs-got-here.mdx`.                                                               |
| conf-timeline  | conf.zurichjs.com timeline: `zurichjs-conf` `src/data/timeline.ts`.                                                                                                                        |
| old-membership | The production `/membership` page: `origin/main` `src/pages/membership.tsx` (tiers, fees, benefits).                                                                                       |
| old-coffee     | The production `/buy-us-a-coffee` page: `origin/main` `src/pages/buy-us-a-coffee.tsx` (presets, FAQ, "Recent Supporters").                                                                 |
| old-donate     | The production `/donate` page: `origin/main` `src/pages/donate.tsx` (Twint QR, cash box).                                                                                                  |
| prospectus     | The 2026 sponsorship prospectus (PDF from the owner, 3rd November 2026): our beginnings, 70% turnout at the first meetup, 436 conference CFP submissions, 30+ partners, 10+ countries.     |

## Timeline

| Milestone                                                                               | Source                         | Status                                                      |
| --------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------- |
| July 2024, Faris and Bogdan meet at a Zürich ReactJS meetup                             | conf-blog                      |                                                             |
| 14 Nov 2024, first meetup, 34 developers at novu, Nico Martin speaks; 70% of RSVPs came | old-about, prospectus          |                                                             |
| Jan 2025, 100 LinkedIn followers, 80–90 active Meetup members                           | old-about                      |                                                             |
| Feb 2025, Evangelia from Thessaloniki; Web Zurich partnership                           | old-about                      |                                                             |
| Mar 2025, React Paris and Code Blossom partnerships, with CityJS and Grusp              | old-about                      |                                                             |
| Mar 2025, Vue Zurich joins; Adam Berecz speaks                                          | old-about                      |                                                             |
| Apr 2025, Smallpdf hosts the fourth meetup                                              | old-about                      |                                                             |
| May, June, July, Sep, Oct 2025 meetups                                                  | old-about                      |                                                             |
| 18 Jun 2025, ZurichJS becomes official through the Swiss JavaScript Group               | conf-blog                      |                                                             |
| Nov 2025, one-year anniversary at Pause im Foifi, presented by Digitec Galaxus          | old-about                      |                                                             |
| 14 Nov 2025, first ZurichJS Conf tickets on sale                                        | conf-timeline                  | **confirm** the date tickets actually went on sale          |
| Jan 2026, Vue x Stripe meetup with Stripe and GetYourGuide                              | old-about                      |                                                             |
| 3 Apr 2026, conference CFP closes with 434 talk submissions, reviewed anonymised        | owner, CFP-closed post         |                                                             |
| June 2026, OSS Award at JSNation                                                        | conf-blog, Site settings award |                                                             |
| Sep 2026, conference warm-up meetup at GetYourGuide with GYFF and FIN                   | old-today                      | **confirm**; linked to event `sep-2026` if that slug exists |
| 9–12 Sep 2026, the first ZurichJS Conf at Technopark Zürich                             | conf-timeline                  | **confirm** it took place as planned                        |

Left out because no source confirms them: attendance at the conference (the conference site's "300–500 attendees", "19 speakers", "6 workshops" are planned figures, not results), a "Front-Conf warm-up" (commented out in the old site), and the 2nd anniversary (12 November 2026): **confirm** it took place, then add it.

## Team

| Person            | Role shown                    | Source                                                                                                                  | Status               |
| ----------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Faris Aziz        | Co-founder and lead organiser | old-about, conf-blog                                                                                                    |                      |
| Bogdan Mihai Ilie | Co-founder and lead organiser | old-about, conf-blog                                                                                                    |                      |
| Nadja Hesselbjerg | Core team                     | conf-blog ("joined the core team"); old-about said "Community Supporter"; joined in May 2025 (owner, 2nd November 2026) | **confirm** the role |
| 13 volunteers     | ZurichJS Conf 2026            | conf-about; Saurav Tiru removed (attendee, owner 4th November 2026)                                                     |                      |

Removed at the owner's request (2nd November 2026): Enrique Ruiz Durazo (contributors) and Colin Schwarz (ZurichJS Conf team). Photos: Faris and Bogdan were already in V2; Nadja's comes from conf.zurichjs.com/about (`/images/team/nadja.png`, on black), chosen by the owner on 2nd November 2026.

## Partners

All partners come from old-partners. The seed script marks as **current** what the old site presented as active: the tiered sponsors (Stripe, GYFF, FIN) and the community, conference and supporting partners. Vercel, Ginetta and Code Blossom are withdrawn from promotion (owner, 2nd November 2026): if the seed creates them, leave them not current; the site ignores them in every list anyway. Venue hosts are listed as hosts, never as current sponsors. **Confirm** every "current" flag and add start and end dates in the Studio before publishing the partner drafts.

## Membership

| Item                                                                                                                                                             | Source                                                          | Status                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fees: Basic CHF 50 a quarter or 175 a year, Supporter CHF 75 or 250. The monthly option is gone; CHF 14.50 and 21 remain only as the "That's CHF … a month" line | old-membership (`src/pages/membership.tsx`)                     | matches; covered by the membership journey test                                                                                                                                                                                                                                                                                                             |
| Supporter benefit "Free or discounted workshops"                                                                                                                 | old-membership; kept unchanged by the owner                     | **confirm** what it covers now. Checked 2026-11-02: the old site's standalone workshops gave a 20% discount to signed-in community accounts, not to association Supporters, and they are retired. conf.zurichjs.com lists conference workshops (10th September 2026, now past) and mentions no member or Supporter discount. No note was added to the page. |
| Basic "Stay informed and vote on small decisions"; Supporter "Voting rights"                                                                                     | old-membership (the only source; no statutes in any repository) | **confirm** with the association's rules what each tier may vote on. The page uses production's words and points questions to hello@zurichjs.com.                                                                                                                                                                                                           |
| Per-year totals (Basic CHF 200 quarterly, 175 yearly; Supporter CHF 300, 250)                                                                                    | arithmetic on the fees above                                    | derived, tested in `apps/web/test/membership.test.ts`                                                                                                                                                                                                                                                                                                       |

## Donations

| Item                                                                       | Source                                                                      | Status                                                                                                                |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Presets CHF 10 to 50 and what each pays for                                | old-coffee (`src/pages/buy-us-a-coffee.tsx`)                                | matches                                                                                                               |
| Cancelling a monthly donation by email, "No questions asked"               | old-coffee FAQ                                                              | matches                                                                                                               |
| Thank you: MountainAsh, Patrick Stillhart, Mario Vasile (with their links) | old-coffee "Recent Supporters"                                              | **confirm** they are happy to stay listed; production also showed photos and dates (March and May 2025), not restored |
| Tax deductibility                                                          | old-coffee FAQ said "not yet tax-deductible" and approval was being pursued | **owner decision.** Not shown: no current source. Add an answer only once the association's status is confirmed.      |
| "Feed the Box": cash at meetups                                            | old-donate (`src/pages/donate.tsx`)                                         | **confirm** the box still exists before adding it back                                                                |
| Twint QR                                                                   | old-donate (`public/images/twint-code.png`)                                 | shown only once uploaded to Site settings                                                                             |

## Event times (2026-11-02)

- **confirm** that an event's `datetime` is the start shown on Meetup, and that the site may call it "Starts" (not "Doors"). See [the decision record](/reference/decisions/launch-restoration.md), "Schedule fields and feedback availability". If organisers mean doors, say so and the label changes in one place (`timesLine` in `packages/events/src/schedule.ts`).
- **confirm** the real programmes: no production event has an `agenda`, so doors, welcome, breaks, networking and talk times show nowhere. Organisers add them per event (the Studio's "Fill programme from talks" writes the old template as a draft to check). Until then the site estimates the evening from the start time and marks it "Times are approximate" (owner, 4th November 2026).
- **confirm** that feedback should open at the start time (before doors would be unusual) rather than earlier for legacy links.

### The code-side partner record (2026-11-02)

`packages/content/src/partners.ts` is the seed of the `partners` table and what a build without the database shows ([Partners](/domains/partners/overview.md)). It follows production exactly; these points could not be verified as current:

| Item                                                                                                                               | What the site shows                                      | Source                                                                             | Status                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Stripe (Builder), GYFF and FIN (Supporters)                                                                                        | Current sponsors, by tier                                | old-partners (last changed 20 May 2026)                                            | **confirm** each is still sponsoring after the conference |
| Stripe                                                                                                                             | Current Builder sponsor                                  | old-partners lists it as Builder; old-previous also lists it as a previous sponsor | **confirm** which is right                                |
| WhatTheStack, CityJS, iJS Munich, Grusp                                                                                            | Current conference partners with member perks            | old-partners                                                                       | **confirm** the perks still run                           |
| Web Zurich                                                                                                                         | Current community partners                               | old-partners                                                                       | **confirm**                                               |
| Swiss Dev Jobs, JetBrains                                                                                                          | Current supporting partners                              | old-partners                                                                       | **confirm**                                               |
| novu, GetYourGuide, Smallpdf, Orbiz Josef                                                                                          | Venue partners ("have hosted"), never called current     | old-partners                                                                       |                                                           |
| Voxxed Days Zurich, DotJS, React Paris, Dynatrace                                                                                  | Previous partners and sponsors, no links                 | old-previous                                                                       |                                                           |
| Event hosts on past event pages                                                                                                    | The venue partner named in the event's Sanity `location` | production Sanity                                                                  |                                                           |
| Supporters of `sep-2026` (GetYourGuide venue, GYFF, FIN) and `pro-zurichjs-meetup-9` (Dynatrace)                                   | "Thanks to" on those event pages                         | old-today, old-about                                                               |                                                           |
| Reach figures (900 members, 50–100 RSVPs, 15'000+ views, 525+ LinkedIn followers, 35% repeat, 114 RSVPs for one meetup, countries) | Shown as "published on zurichjs.com in October 2025"     | old-stats                                                                          | **confirm** or replace with current numbers               |

Owner's answers, 19th November 2026: Stripe stays a current Builder. SAE Institute Zürich, novu, GetYourGuide and Orbiz Josef are current hosts; Smallpdf is a past host. CityJS stays a past partner. iJS Munich is no longer a partner and is not shown. Web Zurich was removed too, and is shown again as a community partner since 25th November 2026. GYFF is moving to a higher tier, which is to come from the sponsorships database. What is still open is in [the partner review Spec](/domains/partners/specs/partner-data-review.md).
| Tier prices and benefits | As production, with one thousands separator and no em dashes | old-tiers | **confirm** still valid for 2027 |

Changes of 2nd November 2026:

| Item                                                         | What the site shows                                                          | Source                             | Status                                                    |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------- |
| Vercel, Ginetta, Code Blossom                                | Not promoted anywhere; a past event they hosted still names them             | owner, 2nd November 2026           | done                                                      |
| Workshop perk ("Co-host one exclusive workshop per year")    | Removed                                                                      | old-tiers; workshops discontinued  | done                                                      |
| One-time price coverage, monthly minimum term                | "Ask us what it covers"                                                      | production silent                  | **owner decision**                                        |
| Host covering speaker travel "qualifies as Community Friend" | Production's sentence only                                                   | old-tiers, no explanation          | **owner decision**: why it equals Friend and for how long |
| Attendee profile (75%+, 40%, 60%+)                           | Labelled as conf.zurichjs.com/sponsorship's meetup attendee profile, undated | conf-sponsor                       | **confirm** date and method                               |
| 520 people RSVP'd yes, 36% to 2 or more                      | "Meetup RSVPs, November 2024 to September 2026", RSVPs not check-ins         | owner's Meetup export (18 meetups) |                                                           |

Not added, because production gives no role or logo: Stripe for `jan-2026` (named in the title), Digitec Galaxus for the first anniversary ("presented by"), Cloudflare for September 2025, and Sentry, Supabase and Remotion (removed from the production list in May 2026).

## Talk proposals and contact (2026-11-02)

| Item                                                                                                                                                  | Source                                                                                                                                                        | Status                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| CFP fields, topic list, image guidance (square, 400 by 400 pixels)                                                                                    | origin/main `src/components/cfp/*`, `src/pages/api/submit-talk.ts`                                                                                            | matches                                                                                                                                           |
| Lengths: lightning 10 and full talks 20 minutes                                                                                                       | owner, 4th November 2026 (earlier: origin/main `TalkSection.tsx`, 5 and 25 minutes)                                                                           |                                                                                                                                                   |
| Travel and accommodation not promised for meetup speakers                                                                                             | origin/main `CFPNotice.tsx` and `contact.tsx` FAQ ("not covered"), against `partners.ts`, `/donate`, `/about` (speaker travel paid by sponsors and donations) | **confirm** the policy; the copy promises nothing either way                                                                                      |
| "Mostly JavaScript and the web, but not only"                                                                                                         | origin/main `SubmissionGuidelines.tsx`; `/about/why-zurichjs` (Laravel talk); Sanity talk tags                                                                | matches                                                                                                                                           |
| Meetups most months, two or three talks, talks picked by theme and availability                                                                       | origin/main `CFPNotice.tsx`, `SubmissionGuidelines.tsx`                                                                                                       | matches                                                                                                                                           |
| Organisers on /contact: Faris (speaking, sponsorship, general), Bogdan (partnerships, collaborations, technical), with faris@ and bogdan@zurichjs.com | origin/main `src/pages/contact.tsx`                                                                                                                           | the organisers' own addresses are no longer shown, hello@zurichjs.com is (owner, 1st December 2026); **confirm** the responsibilities are current |
| FAQ: speaking, travel, beginners, hosting, getting involved                                                                                           | origin/main `src/pages/contact.tsx`                                                                                                                           | matches, reworded; replies promise no time                                                                                                        |
| Code of conduct reporting route                                                                                                                       | `apps/web/src/content/policies/code-of-conduct.md`, "Reporting Guidelines"                                                                                    | matches (legal page unchanged)                                                                                                                    |

## Related concepts

- [Content](/domains/content/overview.md), [Partners](/domains/partners/overview.md), [Membership](/domains/membership/overview.md), [Donations](/domains/donations/overview.md), [Talk proposals](/domains/talk-proposals/overview.md), [Events](/domains/events/overview.md)

# Related specs

- [Member perks](/domains/membership/specs/member-perks.md)
- [Review every partner, then seed the production database](/domains/partners/specs/partner-data-review.md)
