/**
 * Fills the `partners` table from the list in packages/content/src/partners.ts and the logo files in
 * apps/web/public/images/partners (docs/domains/partners/overview.md).
 *
 *   pnpm partners:seed                                          # the local Docker Postgres (localhost:54322)
 *   MEMBERSHIP_DB_URL=… pnpm partners:seed                      # a deployed database: a dry run, read-only
 *   MEMBERSHIP_DB_URL=… pnpm partners:seed --apply --host=<the database's host name>
 *
 * It only adds: a partner whose id is already in the table is left exactly as it is. Everything is
 * written in one transaction, because a build shows the table as soon as it has one row. Writing to a
 * deployed database is the owner's decision (docs/conventions/working-rules.md).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { PARTNERS } from '@zurichjs/content';
import { postgresPartners, type NewPartner, type NewPartnerLogo, type LogoVariant, type Queryable } from '@zurichjs/sponsorship';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]', 'db'];
const url = process.env.MEMBERSHIP_DB_URL || 'postgres://postgres:postgres@localhost:54322/zurichjs';
const client = new pg.Client({ connectionString: url });
// The host the driver connects to, which a `host` parameter in the URL overrides.
const host = client.host;
const local = LOCAL_HOSTS.includes(host);
const apply = local || process.argv.includes('--apply');
if (!local && apply && !process.argv.includes(`--host=${host}`)) {
  console.error(`[seed-partners] refused: ${host} is not a local database. Add --host=${host} to say you mean it.`);
  process.exit(1);
}

const TYPES: Record<string, string> = { svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp' };
const publicDir = join(import.meta.dirname, '../public');

// Every file is read and checked before anything is written.
const planned = PARTNERS.map((p) => {
  const record: NewPartner = {
    id: p.id,
    name: p.name,
    url: p.url ?? null,
    kinds: p.kinds,
    tier: p.tier ?? null,
    current: p.current,
    delisted: p.delisted === true,
    description: p.description ?? null,
    blurb: p.blurb ?? null,
    allowReferrer: p.allowReferrer === true,
    logoBackground: p.logoBackground?.toLowerCase() ?? null,
    logoKnockout: p.logoKnockout === true,
    venueNames: p.venueNames ?? [],
    supportedEvents: p.supportedEvents ?? [],
  };
  const logos = (
    [
      ['colour', p.logo],
      ['mono', p.logoBlack],
    ] as const
  ).flatMap(([variant, path]): [LogoVariant, NewPartnerLogo][] => {
    if (!path?.startsWith('/')) return [];
    const filename = path.split('/').pop()!;
    const contentType = TYPES[filename.split('.').pop() ?? ''];
    if (!contentType) throw new Error(`${p.id}: ${filename} is not an SVG, PNG or WebP`);
    const data = new Uint8Array(readFileSync(join(publicDir, path)));
    return [[variant, { contentType, filename, data, ratio: variant === 'colour' ? (p.logoRatio ?? null) : null, opaque: variant === 'colour' && p.logoOpaque === true }]];
  });
  return { record, logos };
});

await client.connect();
try {
  const store = postgresPartners(client as unknown as Queryable);
  await client.query(apply ? 'begin' : 'begin read only');
  if (apply) await client.query('lock table partners in exclusive mode');
  const have = new Set((await client.query<{ id: string }>('select id from partners')).rows.map((r) => r.id));
  const missing = planned.filter((p) => !have.has(p.record.id));
  const logos = missing.reduce((n, p) => n + p.logos.length, 0);
  if (!local && have.size > 0) console.log(`  already there, left as they are: ${[...have].sort().join(', ')}`);
  if (!local)
    for (const { record: r, logos: l } of missing)
      console.log(`  + ${r.id}: ${r.name}; ${r.kinds.join(', ')}; ${r.tier ?? 'no tier'}; ${r.delisted ? 'not shown' : r.current ? 'current' : 'past'}; ${l.length} logo`);
  if (apply) {
    for (const p of missing) {
      await store.create(p.record);
      for (const [variant, logo] of p.logos) await store.setLogo(p.record.id, variant, logo);
    }
  }
  await client.query(apply ? 'commit' : 'rollback');
  console.log(
    `[seed-partners] ${apply ? 'added' : 'dry run, would add'} ${missing.length} partners and ${logos} logos, ${planned.length - missing.length} already there (${host})`,
  );
} catch (cause) {
  await client.query('rollback').catch(() => undefined);
  throw cause;
} finally {
  await client.end();
}
