/**
 * The member store on Postgres (Netlify Database in production; a throwaway
 * local Postgres in tests). Server-side only. Every write goes through the
 * member_* SQL functions in apps/web/database/migrations, so a status
 * change and its audit row are one transaction.
 *
 * It takes anything with pg's `query(text, params)`: the `pool` from
 * a `pg.Pool` (apps/web/src/server/membership-db.ts) or a `pg.Client`.
 */
import { checkTransition, TransitionError } from './state.ts';
import { CLAIM_TTL_MS, DuplicateEmail, MemberNotFound, normaliseEmail, type MemberStore, type MemberDelivery, type CheckoutAttempt } from './store.ts';
import type { Actor, Certificate, Member, MemberEvent, MemberPatch, Status } from './types.ts';

export interface Queryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

export interface MemberRow {
  id: string;
  user_id: string | null;
  email: string;
  kind: Member['kind'];
  name: string;
  organisation_name: string | null;
  level: Member['level'];
  cycle: Member['cycle'];
  category: Member['category'];
  status: Member['status'];
  ended_reason: Member['endedReason'];
  source: Member['source'];
  joined_at: string | Date | null;
  paid_until: string | Date | null;
  payment_mode: Member['paymentMode'];
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  notes: string | null;
  birth_date: string | Date | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  phone: string | null;
  resigned_at: string | Date | null;
  resignation_confirmed_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface CertificateRow {
  id: string;
  member_id: string;
  number: string;
  level: Member['level'];
  period_start: string | Date;
  period_end: string | Date;
  stripe_invoice_id: string | null;
  issued_at: string | Date;
  name: string;
  organisation_name: string | null;
}

interface EventRow {
  id: string | number;
  member_id: string;
  type: string;
  from_status: MemberEvent['fromStatus'];
  to_status: MemberEvent['toStatus'];
  actor_kind: Actor['kind'];
  actor_id: string;
  payload: Record<string, unknown>;
  at: string | Date;
}

/** pg returns `date` columns as Date at local midnight unless told otherwise; keep YYYY-MM-DD. */
const day = (v: string | Date | null): string | null => {
  if (v === null) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
};
const iso = (v: string | Date) => (typeof v === 'string' ? new Date(v).toISOString() : v.toISOString());

export const fromRow = (r: MemberRow): Member => ({
  id: r.id,
  userId: r.user_id,
  email: r.email,
  kind: r.kind,
  name: r.name,
  organisationName: r.organisation_name,
  level: r.level,
  cycle: r.cycle,
  category: r.category,
  status: r.status,
  endedReason: r.ended_reason,
  source: r.source,
  joinedAt: day(r.joined_at),
  paidUntil: day(r.paid_until),
  paymentMode: r.payment_mode,
  stripeCustomerId: r.stripe_customer_id,
  stripeSubscriptionId: r.stripe_subscription_id,
  notes: r.notes,
  birthDate: day(r.birth_date),
  street: r.street,
  postalCode: r.postal_code,
  city: r.city,
  phone: r.phone,
  resignedAt: r.resigned_at ? iso(r.resigned_at) : null,
  resignationConfirmedAt: r.resignation_confirmed_at ? iso(r.resignation_confirmed_at) : null,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

const certFromRow = (r: CertificateRow): Certificate => ({
  id: r.id,
  memberId: r.member_id,
  number: r.number,
  level: r.level,
  periodStart: day(r.period_start)!,
  periodEnd: day(r.period_end)!,
  stripeInvoiceId: r.stripe_invoice_id,
  issuedAt: iso(r.issued_at),
  name: r.name,
  organisationName: r.organisation_name,
});

const PATCH_COLUMNS: Record<keyof MemberPatch, string> = {
  userId: 'user_id',
  kind: 'kind',
  name: 'name',
  organisationName: 'organisation_name',
  level: 'level',
  cycle: 'cycle',
  category: 'category',
  paidUntil: 'paid_until',
  paymentMode: 'payment_mode',
  notes: 'notes',
  joinedAt: 'joined_at',
  source: 'source',
  birthDate: 'birth_date',
  street: 'street',
  postalCode: 'postal_code',
  city: 'city',
  phone: 'phone',
};

export const toPatchRow = (patch: MemberPatch): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(patch)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [PATCH_COLUMNS[k as keyof MemberPatch], v]),
  );

/** A database error mapped to the store's errors where there is one. */
function mapError(err: unknown): Error {
  const e = err as { code?: string; message?: string; constraint?: string };
  const msg = e.message ?? '';
  if (msg.includes('member_transition_conflict')) return new TransitionError('The membership changed in the meantime. Look again.', 'conflict');
  if (msg.includes('member_not_deletable')) return new TransitionError('Only a sign-up that never paid can be deleted.', 'conflict');
  if (e.code === '23505' && (e.constraint === 'members_email_key' || /email/.test(msg))) return new DuplicateEmail('that email');
  if (e.code === 'P0002') return new MemberNotFound('');
  return err instanceof Error ? err : new Error(msg);
}

interface MemberPool extends Queryable {
  connect(): Promise<Queryable & { release(destroy?: boolean): void }>;
}

function isPool(db: Queryable): db is MemberPool {
  return 'totalCount' in db && 'connect' in db;
}

export function postgresStore(db: Queryable, locked = false): MemberStore {
  const q = async <R>(text: string, params: unknown[] = []): Promise<R[]> => {
    try {
      return (await db.query<R>(text, params)).rows;
    } catch (err) {
      throw mapError(err);
    }
  };
  const one = async (where: string, value: unknown): Promise<Member | null> => {
    const rows = await q<MemberRow>(`select * from members where ${where} = $1 limit 1 ${locked ? 'for update' : ''}`, [value]);
    return rows[0] ? fromRow(rows[0]) : null;
  };
  const fn = async (call: string, params: unknown[]) => fromRow((await q<MemberRow>(`select * from ${call}`, params))[0]!);

  return {
    async transaction(work) {
      if (locked) return work(this);
      if (!isPool(db)) throw new Error('A connection pool is required for membership transactions.');
      const client = await db.connect();
      let destroy = false;
      try {
        await client.query('begin');
        const result = await work(postgresStore(client, true));
        await client.query('commit');
        return result;
      } catch (error) {
        try {
          await client.query('rollback');
        } catch {
          destroy = true;
        }
        throw error;
      } finally {
        client.release(destroy);
      }
    },
    async lastEmailChange(id) {
      return (
        (await q<{ id: string }>("select id::text from member_events where member_id=$1 and type='email_changed' order by member_events.id desc limit 1", [id]))[0]?.id ?? null
      );
    },
    async linkVerifiedUser(userId, email) {
      const rows = await q<MemberRow>(
        `with linked as (
        update members set user_id=$1 where email=$2 and user_id is null and anonymised_at is null returning *
      ), audit as (
        insert into member_events(member_id,type,actor_kind,actor_id,payload)
        select id,'updated','member',$1,'{"fields":["user_id"]}'::jsonb from linked
      ) select * from linked`,
        [userId, normaliseEmail(email)],
      );
      if (rows[0]) return fromRow(rows[0]);
      const current = await one('user_id', userId);
      return current?.email === normaliseEmail(email) ? current : null;
    },
    async retireSubscription(id) {
      await q('select member_retire_subscription($1)', [id]);
    },
    async retiredSubscription(id, sub) {
      return (await q('select 1 from member_retired_subscriptions where member_id=$1 and subscription_id=$2', [id, sub])).length > 0;
    },
    async dueResignations(today) {
      return (
        await q<MemberRow>(
          "select * from members where status='resigning' and payment_mode='manual' and resignation_confirmed_at is not null and paid_until <= $1 order by paid_until,id limit 100",
          [today],
        )
      ).map(fromRow);
    },
    async pendingOperations() {
      return (await q<{ operation: string }>('select distinct operation from member_deliveries where payload is not null')).map((r) => r.operation);
    },
    async recordInvoice(id, invoice, sub, outcome) {
      const historical = await q('select 1 from certificates where stripe_invoice_id=$1 and member_id<>$2', [invoice, id]);
      if (historical.length) return 'conflict';
      const changed = await q(
        `insert into member_invoice_outcomes as prior(invoice,member_id,subscription_id,outcome) values ($1,$2,$3,$4)
         on conflict(invoice) do update set outcome=excluded.outcome
         where prior.member_id=excluded.member_id and prior.subscription_id=excluded.subscription_id and prior.outcome<>'paid'
         returning invoice`,
        [invoice, id, sub, outcome],
      );
      if (changed.length) return 'apply';
      const settled = await q('select 1 from member_invoice_outcomes where invoice=$1 and member_id=$2 and subscription_id=$3', [invoice, id, sub]);
      return settled.length ? 'settled' : 'conflict';
    },
    async checkoutAttempt(id) {
      return (await q<{ attempt: CheckoutAttempt }>('select attempt from member_checkout_attempts where member_id=$1', [id]))[0]?.attempt ?? null;
    },
    async saveCheckoutAttempt(id, attempt) {
      await q('insert into member_checkout_attempts values ($1,$2) on conflict(member_id) do update set attempt=excluded.attempt', [id, JSON.stringify(attempt)]);
    },
    async enqueue(id, operation, key, payload) {
      await q('insert into member_deliveries (member_id,operation,key,payload) values ($1,$2,$3,$4) on conflict(key) do nothing', [id, operation, key, JSON.stringify(payload)]);
    },
    async pendingDeliveries(operation) {
      return q<{ memberId: string; key: string; payload: MemberDelivery }>(
        `select member_id as "memberId",key,payload from member_deliveries where operation=$1 and payload is not null order by sequence ${locked ? 'for update' : ''}`,
        [operation],
      );
    },
    async delivered(key) {
      await q('update member_deliveries set payload=null where key=$1', [key]);
    },
    async stripePrepared(id, lease) {
      const [row] = await q<{ prepared: boolean }>('select prepared from stripe_events where id=$1 and lease=$2 and processed_at is null for update', [id, lease]);
      if (!row) throw new Error('Membership event lease expired.');
      return row.prepared;
    },
    async prepareStripeEvent(id, lease) {
      await q('update stripe_events set prepared=true where id=$1 and lease=$2', [id, lease]);
    },
    get: (id) => one('id', id),
    byEmail: (email) => one('email', normaliseEmail(email)),
    byUser: (uid) => one('user_id', uid),
    byStripeSubscription: (sid) => one('stripe_subscription_id', sid),
    byStripeCustomer: (cid) => one('stripe_customer_id', cid),
    search: async ({ q: text, status, limit = 200 }) => {
      const needle = text?.trim() ? `%${text.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const rows = await q<MemberRow>(
        `select * from members
         where ($1::member_status is null or status = $1)
           and ($2::text is null or name ilike $2 or email::text ilike $2 or organisation_name ilike $2)
         order by created_at desc limit $3`,
        [status ?? null, needle, Math.min(Math.max(limit, 1), 1000)],
      );
      return rows.map(fromRow);
    },
    statusCounts: async () =>
      Object.fromEntries((await q<{ status: Status; n: number }>('select status, count(*)::int as n from members group by status')).map((r) => [r.status, r.n])),
    confirmedResignations: async () =>
      (await q<{ n: number }>("select count(*)::int as n from members where status = 'resigning' and resignation_confirmed_at is not null"))[0]?.n ?? 0,
    byStatus: async (status) => (await q<MemberRow>('select * from members where status = $1 order by created_at asc limit 500', [status])).map(fromRow),
    create: (m, actor) =>
      fn('member_create($1::jsonb, $2, $3)', [
        JSON.stringify({
          email: normaliseEmail(m.email),
          kind: m.kind,
          name: m.name,
          organisation_name: m.organisationName,
          level: m.level,
          cycle: m.cycle,
          category: m.category,
          status: m.status,
          source: m.source,
          joined_at: m.joinedAt,
          paid_until: m.paidUntil,
          payment_mode: m.paymentMode,
          notes: m.notes,
          user_id: m.userId ?? null,
          birth_date: m.birthDate ?? null,
          street: m.street ?? null,
          postal_code: m.postalCode ?? null,
          city: m.city ?? null,
          phone: m.phone ?? null,
        }),
        actor.kind,
        actor.id,
      ]),
    update: (id, patch, actor) => fn('member_update($1, $2::jsonb, $3, $4)', [id, JSON.stringify(toPatchRow(patch)), actor.kind, actor.id]),
    changeEmail: (id, email, actor) => fn('member_change_email($1, $2, $3, $4)', [id, normaliseEmail(email), actor.kind, actor.id]),
    linkStripe: (id, ids, actor) => fn('member_link_stripe($1, $2, $3, $4, $5)', [id, ids.customerId ?? null, ids.subscriptionId ?? null, actor.kind, actor.id]),
    confirmResignation: (id, actor, payload = {}) => fn('member_confirm_resignation($1, $2, $3, $4::jsonb)', [id, actor.kind, actor.id, JSON.stringify(payload)]),
    async transition(id, input) {
      const current = await one('id', id);
      if (!current) throw new MemberNotFound(id);
      if (input.from && current.status !== input.from) throw new TransitionError('The membership changed in the meantime. Look again.', 'conflict');
      const t = checkTransition(current, input.to, input.actor.kind, input.reason);
      return fn('member_transition($1, $2, $3, $4, $5, $6, $7::jsonb)', [id, t.from, t.to, t.endedReason, input.actor.kind, input.actor.id, JSON.stringify(input.payload ?? {})]);
    },
    async deletePending(id) {
      await q('select member_delete_pending($1)', [id]);
    },
    async acceptTerms(id, version, actor) {
      await q('select member_accept_terms($1, $2, $3, $4)', [id, version, actor.kind, actor.id]);
    },
    async acceptedTerms(id) {
      const rows = await q<{ version: string }>('select version from terms_acceptances where member_id = $1 order by accepted_at desc, id desc limit 1', [id]);
      return rows[0]?.version ?? null;
    },
    async issueCertificate(id, term, actor) {
      const rows = await q<CertificateRow>('select * from member_issue_certificate($1, $2::date, $3::date, $4, $5, $6)', [
        id,
        term.periodStart,
        term.periodEnd,
        term.stripeInvoiceId,
        actor.kind,
        actor.id,
      ]);
      return certFromRow(rows[0]!);
    },
    async certificates(id) {
      return (await q<CertificateRow>('select * from certificates where member_id = $1 order by period_start desc', [id])).map(certFromRow);
    },
    async claimStripeEvent(eventId, type) {
      const claimed = await q<{ lease: string }>(
        `insert into stripe_events (id, type, claimed_at, lease) values ($1, $2, now(), gen_random_uuid())
         on conflict (id) do update set claimed_at = now(), lease=excluded.lease
         where stripe_events.processed_at is null and (stripe_events.claimed_at is null or stripe_events.claimed_at < now() - make_interval(secs => $3))
         returning lease`,
        [eventId, type, CLAIM_TTL_MS / 1000],
      );
      if (claimed[0]) return claimed[0];
      const rows = await q<{ done: boolean }>('select processed_at is not null as done from stripe_events where id = $1', [eventId]);
      return rows[0]?.done ? 'done' : 'busy';
    },
    async markStripeEvent(id, lease) {
      const rows = await q('update stripe_events set processed_at=now(),lease=null,claimed_at=null where id=$1 and lease=$2 returning id', [id, lease]);
      if (!rows.length) throw new Error('Membership event lease expired.');
    },
    async releaseStripeEvent(id, lease) {
      await q("update stripe_events set claimed_at='-infinity',lease=null where id=$1 and lease=$2 and processed_at is null", [id, lease]);
    },
    async logEvent(id, type, actor, payload) {
      await q('insert into member_events (member_id, type, actor_kind, actor_id, payload) values ($1, $2, $3, $4, $5::jsonb)', [
        id,
        type,
        actor.kind,
        actor.id,
        JSON.stringify(payload),
      ]);
    },
    async events(id) {
      const rows = await q<EventRow>('select * from member_events where member_id = $1 order by at asc, id asc', [id]);
      return rows.map((r) => ({
        id: String(r.id),
        memberId: r.member_id,
        type: r.type,
        fromStatus: r.from_status,
        toStatus: r.to_status,
        actor: { kind: r.actor_kind, id: r.actor_id },
        payload: r.payload,
        at: iso(r.at),
      }));
    },
  };
}
