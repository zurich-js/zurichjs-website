/** The approved raffle and fee policies: the values in code are well formed, and nothing reads the old environment variables. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { memoryRaffleStore } from '@zurichjs/raffle';
import { memoryFeeStore, memoryStore } from '@zurichjs/sponsorship';
import { handleAdminRaffles } from '../src/pages/api/membership/admin/raffles/index.ts';
import { SPONSOR_POLICY, type SponsorPolicy } from '../src/server/sponsor-policy.ts';

const REMOVED = [
  ...[
    'TERMS_VERSION',
    'TERMS_URL',
    'RULES_VERSION',
    'RULES_URL',
    'SHARING_POLICY_VERSION',
    'SHARING_NOTICE_URL',
    'SHARING_TERMS_VERSION',
    'RETENTION_DAYS',
    'RETENTION_ANCHOR',
  ].map((n) => `RAFFLE_${n}`),
  ...['POLICY_VERSION', 'PRORATION_MODE', 'PRORATION_POLICY_VERSION'].map((n) => `SPONSOR_FEE_${n}`),
];
/** Files in the repository (tracked or new) that name any of the words. The log keeps its history. */
const filesNaming = (words: string[]) =>
  spawnSync('git', ['grep', '--untracked', '--full-name', '-lwE', words.join('|'), '--', ':/', ':(top,exclude)docs/log.md'], { encoding: 'utf8' })
    .stdout.split('\n')
    .filter(Boolean);

describe('the sponsor policy', () => {
  const { raffleTerms, raffleRules, raffleSharing, raffleRetentionDays, feePassThrough, feeProration } = SPONSOR_POLICY as SponsorPolicy;

  it('names each approved version plainly and links published text over https', () => {
    const versions = [raffleTerms, raffleRules, raffleSharing, feePassThrough, feeProration].flatMap((p) => (p ? [p.version] : []));
    for (const v of raffleSharing ? [...versions, raffleSharing.termsVersion] : versions) expect(v).toMatch(/^[A-Za-z0-9._-]{1,40}$/);
    for (const u of [raffleTerms?.url, raffleRules?.url, raffleSharing?.noticeUrl]) {
      if (u === undefined) continue;
      const { protocol, username, password } = new URL(u);
      expect({ protocol, username, password }).toEqual({ protocol: 'https:', username: '', password: '' });
    }
  });

  it('keeps entries for the number of days the privacy policy names', () => {
    expect(raffleRetentionDays).toBe(90);
    expect(readFileSync(new URL('../src/content/policies/privacy-policy.md', import.meta.url), 'utf8')).toContain(
      ` ${raffleRetentionDays} days after the prize is delivered or the raffle is cancelled.`,
    );
  });

  it('publishes the raffle terms and rules on this site', () => {
    for (const p of [raffleTerms, raffleRules]) {
      const { origin, pathname } = new URL(p!.url);
      expect(origin).toBe('https://zurichjs.com');
      expect(existsSync(new URL(`../src/pages${pathname}.astro`, import.meta.url))).toBe(true);
    }
  });

  it('leaves sharing off, and lets an offer pass the fee on, upgrades included', () => {
    expect(raffleSharing).toBeNull();
    expect([feePassThrough, feeProration]).not.toContain(null);
  });

  it('is what the handlers use when no other policy is given, whatever the environment says', async () => {
    const env = { ADMIN_PASSWORD: 'admin-password-for-tests', ...Object.fromEntries(REMOVED.map((n) => [n, 'from-the-environment'])) };
    const r = await handleAdminRaffles(new Request('https://zurichjs.com/x', { headers: { authorization: 'Bearer admin-password-for-tests' } }), {
      env,
      store: memoryStore(),
      raffles: memoryRaffleStore(),
      fees: memoryFeeStore(),
    });
    expect(await r.json()).toMatchObject({
      terms: { open: true, version: '2026-12-01' },
      rules: { open: true, version: '2026-12-04' },
      fees: { open: false, reason: 'No card tariff is entered yet. ZurichJS covers the fees.' },
    });
  });

  it('is never read from the environment: no file names the old variables', () => {
    expect(filesNaming(['SPONSOR_POLICY'])).toContain('apps/web/src/server/sponsor-policy.ts');
    expect(filesNaming(REMOVED)).toEqual([]);
  });
});
