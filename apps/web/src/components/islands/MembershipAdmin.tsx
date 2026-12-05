/**
 * The admin area (/admin) for the board (owner, 11th November 2026): the password
 * first (ADMIN_PASSWORD, enforced by the site on every deploy), then a sub-navigation
 * of its sections. Memberships (/admin, /admin/memberships): members with search and
 * filters, one member's details, terms, certificates and audit log, confirming
 * resignations, inviting people who asked to join, adding members who paid manually
 * (cash/bank), and CSV export.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Checkbox, ChipGroup, SelectField, TextArea, TextField } from '@zurichjs/design/islands/Field';
import { Notice } from '@zurichjs/design/islands/Notice';
import { Tag } from '@zurichjs/design/islands/Tag';
import { cardClass, chipClass, cx, optionClass, optionInput } from '@zurichjs/design/recipes';
import { Heading } from '@zurichjs/design/islands/Heading';
import { LoadFailed, Loading } from '@zurichjs/design/islands/Loading';
import type { AdminMember } from '../../server/admin-views.ts';
import { CYCLES, RESIGN_REASONS, TIERS, TIER_KEYS, feeLabel, manualTerm, type Cycle, type ResignReason, type TierKey } from '../../lib/membership.ts';
import { lastDay, longDate, shortDate, shortDateTime } from '../../server/dates.ts';
import type { CertificateView } from '../../server/membership.ts';
import { UNREACHABLE, api } from './admin-api.ts';
import { clearDrafts, stay } from './admin-drafts.ts';
import { ChoiceGroup, SubmitButton } from './forms/shared.tsx';
import { PartnersAdmin } from './PartnersAdmin.tsx';
import { SponsorsAdmin } from './SponsorsAdmin.tsx';

type Status = AdminMember['status'];
interface Detail {
  member: AdminMember;
  termsVersion: string | null;
  certificates: CertificateView[];
  events: { id: string; type: string; fromStatus: Status | null; toStatus: Status | null; actor: { kind: string; id: string }; payload: Record<string, unknown>; at: string }[];
}

const STATUS_LABEL: Record<Status, string> = {
  pending: 'Waiting for first payment',
  active: 'Active',
  past_due: 'Payment failed',
  imported_manual: 'Paid manually (cash/bank)',
  resigning: 'Resigning',
  ended: 'Ended',
};
const FILTERS: { value: '' | Status; label: string }[] = [
  { value: '', label: 'All' },
  ...(Object.keys(STATUS_LABEL) as Status[]).map((s) => ({ value: s, label: STATUS_LABEL[s] })),
];

const date = (iso: string | null) => (iso ? shortDate(iso) : '–');
const dateTime = shortDateTime;
/** paid_until is the first unpaid day: show the last paid one. */
const paidThrough = (iso: string | null) => (iso ? shortDate(lastDay(iso)) : '–');

export type AdminSection = 'memberships' | 'sponsors' | 'partners';

const SECTIONS: { key: AdminSection; label: string; href: string }[] = [
  { key: 'memberships', label: 'Memberships', href: '/admin/memberships' },
  { key: 'sponsors', label: 'Sponsors', href: '/admin/sponsors' },
  { key: 'partners', label: 'Partners', href: '/admin/partners' },
];

export default function MembershipAdmin({ section = 'memberships' }: { section?: AdminSection }) {
  const [state, setState] = useState<'loading' | 'signed-out' | 'expired' | 'ready' | 'unreachable' | 'sign-out-failed'>('loading');

  // Signed in or out only on the session route's own answer.
  const checkSession = () => {
    setState('loading');
    void api<{ signedIn?: boolean }>('/api/membership/admin/session').then(({ status, body }) =>
      setState(status === 200 && typeof body.signedIn === 'boolean' ? (body.signedIn ? 'ready' : 'signed-out') : 'unreachable'),
    );
  };
  useEffect(checkSession, []);

  if (state === 'loading') return <Loading>Loading the admin area…</Loading>;
  if (state === 'unreachable')
    return (
      <LoadFailed onRetry={checkSession} title="We couldn’t reach the admin area.">
        The site did not answer, so we can’t tell whether you are signed in. Try again in a moment.
      </LoadFailed>
    );
  if (state === 'signed-out' || state === 'expired') return <SignIn expired={state === 'expired'} onSignedIn={() => setState('ready')} />;
  const signOut = async () => {
    if (stay()) return;
    const { status, body } = await api('/api/membership/admin/logout', { method: 'POST', body: '{}' });
    if (status !== 200 || body.ok !== true) return setState('sign-out-failed');
    clearDrafts();
    setState('signed-out');
  };
  if (state === 'sign-out-failed')
    return (
      <LoadFailed onRetry={() => void signOut()} title="We couldn’t sign you out.">
        The site did not confirm it. This browser may still be signed in. Try again before you leave it.
      </LoadFailed>
    );
  return (
    <div class="flex flex-col gap-8">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Admin" class="flex gap-2 flex-wrap">
          {SECTIONS.map((s) => (
            <a
              key={s.key}
              href={s.href}
              aria-current={s.key === section ? 'page' : undefined}
              class={chipClass(s.key === section)}
              onClick={(e) => {
                // A new tab leaves this one as it is.
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && stay()) e.preventDefault();
              }}
            >
              {s.label}
            </a>
          ))}
        </nav>
        <Button variant="secondary" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
      {section === 'sponsors' ? (
        <SponsorsAdmin onSignedOut={() => setState('expired')} />
      ) : section === 'partners' ? (
        <PartnersAdmin onSignedOut={() => setState('expired')} />
      ) : (
        <Admin onSignedOut={() => setState('expired')} />
      )}
    </div>
  );
}

function SignIn({ expired, onSignedIn }: { expired: boolean; onSignedIn: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <form
      class={cardClass('outline', 'lg', 'max-w-form')}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError('');
        const { status, body } = await api('/api/membership/admin/login', { method: 'POST', body: JSON.stringify({ password }) });
        setBusy(false);
        if (status === 200 && body.ok === true) return onSignedIn();
        setError(status === 0 ? UNREACHABLE : (status < 500 && body.error) || 'We couldn’t complete sign-in. Try again in a moment.');
      }}
    >
      <Heading size="subsection">Sign in</Heading>
      <p class="m-0 text-body text-ink-2">{expired ? 'Your session ended. Enter the admin password to go on.' : 'Enter the admin password.'}</p>
      <TextField
        label="Password"
        type="password"
        name="password"
        autoComplete="current-password"
        value={password}
        onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
      />
      {error && <Notice tone="danger" live title={error} />}
      <SubmitButton busy={busy} class="self-start">
        {busy ? 'Signing in…' : 'Sign in'}
      </SubmitButton>
    </form>
  );
}

function Admin({ onSignedOut }: { onSignedOut: () => void }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'' | Status>('');
  const [members, setMembers] = useState<AdminMember[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [truncated, setTruncated] = useState<{ total: number | null } | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [panel, setPanel] = useState<'invite' | 'add' | null>(null);
  const seq = useRef(0);

  const load = async (query = q, filter = status) => {
    const n = ++seq.current;
    const params = new URLSearchParams({ ...(query ? { q: query } : {}), ...(filter ? { status: filter } : {}) });
    const { status: code, body } = await api<{ members: AdminMember[]; truncated?: boolean; counts: Record<string, number> | null }>(`/api/membership/admin/members?${params}`);
    if (n !== seq.current) return;
    if (code === 401) return onSignedOut();
    if (code !== 200) return setError(body.error ?? 'Could not load the members.');
    setError('');
    setMembers(body.members);
    const total = body.counts ? Object.keys(STATUS_LABEL).reduce((n, s) => n + (body.counts![s] ?? 0), 0) : null;
    setTruncated(body.truncated ? { total } : null);
    if (body.counts) setCounts(body.counts);
  };

  useEffect(() => {
    void load();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- load once on mount
  }, []);

  return (
    <div class="flex flex-col gap-8">
      <div class="flex flex-wrap gap-3">
        <Button href="/api/membership/admin/export.csv" variant="primary" external={false}>
          Export CSV
        </Button>
        <Button variant="secondary" onClick={() => setPanel(panel === 'invite' ? null : 'invite')} aria-expanded={panel === 'invite'}>
          Invite someone to join
        </Button>
        <Button variant="secondary" onClick={() => setPanel(panel === 'add' ? null : 'add')} aria-expanded={panel === 'add'}>
          Add a member who paid manually (cash/bank)
        </Button>
      </div>

      {panel === 'invite' && (
        <InviteMember
          onInvited={(id) => {
            void load();
            setSelected(id);
          }}
          onSignedOut={onSignedOut}
        />
      )}
      {panel === 'add' && (
        <AddMember
          onAdded={(id) => {
            void load();
            setSelected(id);
          }}
          onOpen={setSelected}
          onSignedOut={onSignedOut}
        />
      )}

      {counts && (
        <dl class="m-0 grid grid-cols-auto-sm gap-3">
          {[
            ['Members', counts.members],
            ['Active', counts.active],
            ['Paid manually (cash/bank)', counts.imported_manual],
            ['Payment failed', counts.past_due],
            ['Resigning', counts.resigning],
            ['Waiting for payment', counts.pending],
          ].map(([k, v]) => (
            // Numbers sit at the bottom of every tile, so they line up even when a label wraps.
            <div key={k} class={cardClass('filled', 'sm', 'justify-between')}>
              <dt class="text-meta text-grey-text">{k}</dt>
              <dd class="m-0 text-subsection font-bold tabular-nums">{v ?? 0}</dd>
            </div>
          ))}
        </dl>
      )}

      <form
        class="flex flex-wrap items-end gap-3"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <TextField
          label="Search"
          name="q"
          placeholder="Name, email or organisation"
          value={q}
          onInput={(e) => setQ((e.target as HTMLInputElement).value)}
          class="grow min-w-0 basis-65"
        />
        <SelectField
          label="Status"
          name="status"
          value={status}
          onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value as '' | Status;
            setStatus(v);
            void load(q, v);
          }}
        >
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </SelectField>
        <SubmitButton>Search</SubmitButton>
      </form>

      {error && (
        <LoadFailed
          title={error}
          onRetry={() => {
            setError('');
            void load();
          }}
        />
      )}
      {!members && !error && <Loading>Loading the members…</Loading>}
      {members && truncated && (
        <Notice title={truncated.total === null ? `Showing the newest ${members.length} that match.` : `Showing the newest ${members.length} of ${truncated.total} members.`}>
          <p class="m-0">Search or filter to find the others.</p>
        </Notice>
      )}

      {members && (
        // Phones: one card per member (a six-column table does not fit).
        <ul class="md:hidden m-0 p-0 list-none flex flex-col gap-3" aria-label="Members">
          {members.length === 0 && <li class="text-ink-2">No members match.</li>}
          {members.map((m) => (
            <li key={m.id} class={cardClass(selected === m.id ? 'filled' : 'outline', 'sm', 'gap-1')}>
              <button
                type="button"
                class="bg-transparent border-0 p-0 font-bold text-left text-body underline cursor-pointer self-start"
                onClick={() => setSelected(m.id)}
                aria-expanded={selected === m.id}
              >
                {m.name}
              </button>
              {m.organisationName && <span class="text-meta text-grey-text">{m.organisationName}</span>}
              <span class="text-meta break-all">{m.email}</span>
              <span class="text-meta">
                {m.levelName}, {m.cycle} · {STATUS_LABEL[m.status]}
              </span>
              <span class="text-meta text-grey-text">
                Paid through {paidThrough(m.paidUntil)} · joined {date(m.joinedAt)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {members && (
        <div class="hidden md:block overflow-x-auto border border-grey-frame rounded-card">
          <table class="w-full border-collapse text-compact">
            <caption class="sr-only">Members</caption>
            <thead>
              <tr class="text-left text-grey-text text-meta">
                {['Name', 'Email', 'Membership', 'Status', 'Paid through', 'Joined'].map((h) => (
                  <th key={h} scope="col" class="px-4 py-3 font-bold whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {members.length === 0 && (
                <tr>
                  <td colSpan={6} class="px-4 py-6 text-ink-2">
                    No members match.
                  </td>
                </tr>
              )}
              {members.map((m) => (
                <tr key={m.id} class={cx('border-t border-grey-frame', selected === m.id && 'bg-grey-soft')}>
                  <td class="px-4 py-3">
                    <button
                      type="button"
                      class="bg-transparent border-0 p-0 font-bold text-left underline cursor-pointer"
                      onClick={() => setSelected(m.id)}
                      aria-expanded={selected === m.id}
                    >
                      {m.name}
                    </button>
                    {m.organisationName && <div class="text-meta text-grey-text">{m.organisationName}</div>}
                  </td>
                  <td class="px-4 py-3">{m.email}</td>
                  <td class="px-4 py-3 whitespace-nowrap">
                    {m.levelName}, {m.cycle}
                  </td>
                  <td class="px-4 py-3 whitespace-nowrap">{STATUS_LABEL[m.status]}</td>
                  <td class="px-4 py-3 whitespace-nowrap">{paidThrough(m.paidUntil)}</td>
                  <td class="px-4 py-3 whitespace-nowrap">{date(m.joinedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && <MemberDetail key={selected} id={selected} onClose={() => setSelected(null)} onChanged={() => void load()} onSignedOut={onSignedOut} />}
    </div>
  );
}

function MemberDetail({ id, onClose, onChanged, onSignedOut }: { id: string; onClose: () => void; onChanged: () => void; onSignedOut: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const loadedId = d?.member.id;
  useEffect(() => {
    if (loadedId) heading.current?.focus();
  }, [loadedId]);
  const seq = useRef(0);

  const load = async () => {
    const n = ++seq.current;
    const { status, body } = await api<Detail>(`/api/membership/admin/members/${id}`);
    if (n !== seq.current) return;
    if (status === 401) return onSignedOut();
    if (status !== 200) return setError(body.error ?? 'Could not load the member.');
    setD(body);
  };
  useEffect(() => {
    setD(null);
    setNotice('');
    setError('');
    void load();
    // An answer that arrives after this member's panel closed reaches neither it nor the parent.
    const answers = seq;
    return () => void answers.current++;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reload when the member changes
  }, [id]);

  if (!d)
    return error ? (
      <LoadFailed
        title={error}
        onRetry={() => {
          setError('');
          void load();
        }}
      />
    ) : (
      <Loading>Loading the member…</Loading>
    );
  const m = d.member;
  const rows: [string, string][] = [
    ['Email', m.email],
    ['Membership', `${m.levelName}, ${m.cycle}`],
    ['Status', STATUS_LABEL[m.status] + (m.endedReason ? ` (${m.endedReason})` : '')],
    ['Category', m.category],
    ['Payment', m.paymentMode === 'manual' ? 'manually (cash/bank)' : 'automatic (Stripe)'],
    ['Paid through', paidThrough(m.paidUntil)],
    ['Joined', date(m.joinedAt)],
    ['Signed in before', m.hasAccount ? 'yes' : 'not yet'],
    ['Terms accepted', d.termsVersion ?? 'not yet'],
    ['Source', m.source === 'imported' ? 'imported' : m.source === 'invited' ? 'invited by the board' : 'joined online'],
  ];

  return (
    <section aria-labelledby="h-member" class={cardClass('filled', 'lg', 'gap-6')}>
      <div class="flex flex-wrap items-start justify-between gap-3">
        <h2 id="h-member" ref={heading} tabIndex={-1} class="m-0 text-subsection font-bold">
          {m.organisationName ? `${m.organisationName}, ${m.name}` : m.name}
        </h2>
        <Button variant="plain" onClick={onClose}>
          Close
        </Button>
      </div>
      <dl class="m-0 grid grid-cols-auto-sm gap-x-6 gap-y-3">
        {rows.map(([k, v]) => (
          <div key={k} class="flex flex-col gap-0.5">
            <dt class="text-meta text-grey-text">{k}</dt>
            <dd class="m-0 text-body font-bold break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {(m.stripeCustomerId || m.stripeSubscriptionId) && (
        <p class="m-0 text-meta text-ink-2">
          Stripe:{' '}
          {m.stripeCustomerId && (
            <a href={`https://dashboard.stripe.com/customers/${m.stripeCustomerId}`} target="_blank" rel="noopener" class="font-bold text-black">
              {m.stripeCustomerId}
            </a>
          )}
          {m.stripeSubscriptionId && <> · {m.stripeSubscriptionId}</>}
        </p>
      )}
      {m.notes && <p class="m-0 text-compact bg-white rounded-(--radius-nested) p-card-sm">{m.notes}</p>}
      {m.status !== 'ended' && (
        <ChangeEmail
          id={id}
          m={m}
          onDone={(text) => {
            setNotice(text);
            onChanged();
            void load();
          }}
          onSignedOut={onSignedOut}
        />
      )}

      {m.status === 'imported_manual' && m.paymentMode === 'manual' && (
        <RecordPayment
          id={id}
          m={m}
          onDone={(text) => {
            setNotice(text);
            onChanged();
            void load();
          }}
          onSignedOut={onSignedOut}
        />
      )}
      {['active', 'past_due', 'imported_manual'].includes(m.status) && (
        <RecordResignation
          id={id}
          name={m.name}
          onDone={(text) => {
            setNotice(text);
            onChanged();
            void load();
          }}
          onError={setError}
          onSignedOut={onSignedOut}
        />
      )}
      {m.status === 'resigning' && (
        <div class="flex flex-col gap-3">
          <p class="m-0 text-body">
            {m.resignationConfirmedAt
              ? `Resignation confirmed on ${dateTime(m.resignationConfirmedAt)}${m.resignedAt ? ` (requested ${dateTime(m.resignedAt)})` : ''}. The membership ends ${m.paidUntil ? `on ${paidThrough(m.paidUntil)}, ` : ''}when the paid period ends.`
              : `Resignation requested${m.resignedAt ? ` on ${dateTime(m.resignedAt)}` : ''}, waiting for the board. Confirming ends the membership when the paid period ends (bylaws Art. 5). If invoices are open, it waits until they are paid.`}
          </p>
          <div class="flex flex-wrap gap-3">
            {!m.resignationConfirmedAt && (
              <Button
                variant="primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  const { status, body } = await api<{ lastPaidDay: string | null; emailFailed: boolean }>(`/api/membership/admin/members/${id}/confirm-resignation`, {
                    method: 'POST',
                    body: '{}',
                  });
                  setBusy(false);
                  if (status === 401) return onSignedOut();
                  if (status !== 200) return setError(body.error ?? 'Could not confirm.');
                  setNotice(
                    `Confirmed.${body.lastPaidDay ? ` The membership ends on ${body.lastPaidDay}.` : ''}${body.emailFailed ? ' The email to the member failed: write to them by hand.' : ' The member was emailed.'}`,
                  );
                  onChanged();
                  void load();
                }}
              >
                {busy ? 'Working…' : 'Confirm resignation'}
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                const { status, body } = await api<{ emailFailed: boolean }>(`/api/membership/admin/members/${id}/undo-resignation`, { method: 'POST', body: '{}' });
                setBusy(false);
                if (status === 401) return onSignedOut();
                if (status !== 200) return setError(body.error ?? 'Could not undo the resignation.');
                setNotice(
                  `Resignation undone. The membership continues.${body.emailFailed ? ' The email to the member failed: write to them by hand.' : ' The member was emailed.'}`,
                );
                onChanged();
                void load();
              }}
            >
              Undo resignation
            </Button>
          </div>
        </div>
      )}
      {notice && <Notice tone="success" live title={notice} />}
      {error && <Notice tone="danger" live title={error} />}

      <div class="flex flex-col gap-2">
        <h3 class="m-0 text-card-title font-bold">Certificates</h3>
        {d.certificates.length ? (
          <ul class="m-0 p-0 list-none flex flex-col gap-1.5">
            {d.certificates.map((c, i) => (
              <CertificateRow
                key={c.id}
                memberId={id}
                c={c}
                latest={i === 0}
                email={m.email}
                onSent={(text) => {
                  setError('');
                  setNotice(text);
                  void load();
                }}
                onError={setError}
                onSignedOut={onSignedOut}
              />
            ))}
          </ul>
        ) : (
          <p class="m-0 text-compact text-ink-2">None yet.</p>
        )}
      </div>

      <div class="flex flex-col gap-2">
        <h3 class="m-0 text-card-title font-bold">History</h3>
        <ol class="m-0 p-0 list-none flex flex-col gap-1.5">
          {d.events.map((e) => (
            <li key={e.id} class="text-meta">
              <span class="text-grey-text">{dateTime(e.at)}</span> · {e.type.replace(/_/g, ' ')}
              {e.toStatus && (
                <>
                  : {e.fromStatus ? `${STATUS_LABEL[e.fromStatus]} → ` : ''}
                  {STATUS_LABEL[e.toStatus]}
                </>
              )}{' '}
              <span class="text-grey-text">
                ({e.actor.kind}
                {e.actor.kind === 'board' ? `, ${e.actor.id}` : ''})
              </span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** Invites someone who asked to join: the level and cycle they asked for, and an email to finish joining online with automatic payment. */
function InviteMember({ onInvited, onSignedOut }: { onInvited: (id: string) => void; onSignedOut: () => void }) {
  const [f, setF] = useState({
    kind: 'person' as 'person' | 'organisation',
    name: '',
    organisationName: '',
    email: '',
    level: 'supporter' as TierKey,
    cycle: 'yearly' as Cycle,
    notes: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const err = (field: string) => (error?.field === field ? error.message : undefined);

  return (
    <section aria-labelledby="h-invite" class={cardClass('outline', 'lg')}>
      <div class="flex flex-col gap-1">
        <h2 id="h-invite" class="m-0 text-card-title font-bold">
          Invite someone to join
        </h2>
        <p class="m-0 text-compact text-ink-2">
          For someone who asked to become a member. Choose what they asked for; they get an email to sign in, accept the membership terms and pay with Stripe, renewing
          automatically. They become a member with the first payment.
        </p>
      </div>
      <form
        class="flex flex-col gap-5"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(null);
          setDone(null);
          const { status, body } = await api<{ member?: AdminMember; result?: 'invited' | 'reinvited'; emailed?: boolean; field?: string }>('/api/membership/admin/invite', {
            method: 'POST',
            body: JSON.stringify(f),
          });
          setBusy(false);
          if (status === 401) return onSignedOut();
          if (status !== 200 || !body.member) return setError({ field: body.field, message: body.error ?? 'Could not send the invitation.' });
          const what = body.result === 'reinvited' ? 'invited again' : 'invited';
          setDone(
            body.emailed
              ? `${body.member.name} ${what}: emailed to ${body.member.email} to join as ${body.member.levelName}.`
              : `${body.member.name} ${what}, but the email was not sent. Try again later.`,
          );
          onInvited(body.member.id);
          setF((x) => ({ ...x, name: '', organisationName: '', email: '', notes: '' }));
        }}
      >
        <ChipGroup
          label="Member"
          value={f.kind}
          onChange={(v) => set('kind', v)}
          options={[
            { value: 'person', label: 'A person' },
            { value: 'organisation', label: 'An organisation' },
          ]}
        />
        <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
          <TextField
            label={f.kind === 'organisation' ? 'Name of the person signing for it' : 'Name'}
            name="name"
            value={f.name}
            invalid={!!err('name')}
            error={err('name')}
            onInput={(e) => set('name', (e.target as HTMLInputElement).value)}
          />
          {f.kind === 'organisation' && (
            <TextField
              label="Organisation"
              name="organisationName"
              value={f.organisationName}
              invalid={!!err('organisationName')}
              error={err('organisationName')}
              onInput={(e) => set('organisationName', (e.target as HTMLInputElement).value)}
            />
          )}
          <TextField
            label="Email"
            name="email"
            type="email"
            value={f.email}
            invalid={!!err('email')}
            error={err('email')}
            onInput={(e) => set('email', (e.target as HTMLInputElement).value)}
          />
        </div>
        <ChipGroup label="Membership" value={f.level} onChange={(v) => set('level', v)} options={TIER_KEYS.map((k) => ({ value: k, label: TIERS[k].name }))} />
        <ChipGroup
          label="Billing"
          value={f.cycle}
          onChange={(v) => set('cycle', v)}
          options={CYCLES.map((c) => ({ value: c.value, label: `${c.label}, ${feeLabel(TIERS[f.level], c.value)}` }))}
        />
        <TextArea label="Notes for the board (optional)" name="notes" rows={2} value={f.notes} onInput={(e) => set('notes', (e.target as HTMLTextAreaElement).value)} />
        {error && !error.field && <Notice tone="danger" live title={error.message} />}
        {done && <Notice tone="success" live title={done} class="break-words" />}
        <SubmitButton busy={busy} class="self-start">
          {busy ? 'Sending…' : 'Send invitation'}
        </SubmitButton>
      </form>
    </section>
  );
}

/** One certificate in the member panel: download the signed PDF, or email it to the member (asks first). */
function CertificateRow({
  memberId,
  c,
  latest,
  email,
  onSent,
  onError,
  onSignedOut,
}: {
  memberId: string;
  c: CertificateView;
  latest: boolean;
  email: string;
  onSent: (text: string) => void;
  onError: (text: string) => void;
  onSignedOut: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = `/api/membership/admin/members/${memberId}/certificates/${c.id}`;
  return (
    <li class="flex flex-col gap-2 text-compact">
      <div class="flex flex-wrap items-center gap-2">
        <span>
          <b>{c.number}</b>, {c.levelName}, {c.term}
        </span>
        {latest && <Tag tone="black">Latest</Tag>}
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <Button variant="secondary" href={base} external={false}>
          Download PDF
        </Button>
        {asking ? (
          <>
            <span>
              Email {c.number} to {email}?
            </span>
            <Button
              variant="primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const { status, body } = await api<{ to: string }>(`${base}/send`, { method: 'POST', body: '{}' });
                setBusy(false);
                setAsking(false);
                if (status === 401) return onSignedOut();
                if (status !== 200) return onError(body.error ?? 'Could not send the certificate.');
                onSent(`Certificate ${c.number} emailed to ${body.to}.`);
              }}
            >
              {busy ? 'Sending…' : 'Send'}
            </Button>
            <Button variant="plain" disabled={busy} onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={() => setAsking(true)}>
            Email to member
          </Button>
        )}
      </div>
    </li>
  );
}

/** Adds a member who paid manually (cash/bank): recorded, certificate issued, optionally emailed to set up automatic payment. */
function AddMember({ onAdded, onOpen, onSignedOut }: { onAdded: (id: string) => void; onOpen: (id: string) => void; onSignedOut: () => void }) {
  const thisMonth = new Date().toISOString().slice(0, 7);
  const [f, setF] = useState({
    kind: 'person' as 'person' | 'organisation',
    name: '',
    organisationName: '',
    email: '',
    level: 'supporter' as TierKey,
    cycle: 'yearly' as Cycle,
    startMonth: thisMonth,
    notes: '',
    sendEmail: true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string; memberId?: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const term = /^\d{4}-\d{2}$/.test(f.startMonth) ? manualTerm(f.startMonth, f.cycle) : null;
  const err = (field: string) => (error?.field === field ? error.message : undefined);

  return (
    <section aria-labelledby="h-add" class={cardClass('outline', 'lg')}>
      <div class="flex flex-col gap-1">
        <h2 id="h-add" class="m-0 text-card-title font-bold">
          Add a member who paid manually (cash/bank)
        </h2>
        <p class="m-0 text-compact text-ink-2">
          For someone who paid by cash or bank transfer, also someone whose online joining was never paid or whose membership ended. The site records them as paid until their term
          ends and issues their certificate. They can set up automatic payment, and Stripe charges nothing before the term ends.
        </p>
      </div>
      <form
        class="flex flex-col gap-5"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(null);
          setDone(null);
          const { status, body } = await api<{ member?: AdminMember; certificate?: { number: string }; emailed?: boolean; field?: string; memberId?: string }>(
            '/api/membership/admin/members',
            { method: 'POST', body: JSON.stringify(f) },
          );
          setBusy(false);
          if (status === 401) return onSignedOut();
          if (status !== 200 || !body.member) return setError({ field: body.field, message: body.error ?? 'Could not add the member.', memberId: body.memberId });
          setDone(
            `${body.member.name} added, certificate ${body.certificate?.number}.${body.emailed ? ` Emailed to ${body.member.email} to set up automatic payment.` : f.sendEmail ? ' The email was not sent: write to them by hand.' : ''}`,
          );
          onAdded(body.member.id);
          setF((x) => ({ ...x, name: '', organisationName: '', email: '', notes: '' }));
        }}
      >
        <ChipGroup
          label="Member"
          value={f.kind}
          onChange={(v) => set('kind', v)}
          options={[
            { value: 'person', label: 'A person' },
            { value: 'organisation', label: 'An organisation' },
          ]}
        />
        <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
          <TextField
            label={f.kind === 'organisation' ? 'Name of the person signing for it' : 'Name'}
            name="name"
            value={f.name}
            invalid={!!err('name')}
            error={err('name')}
            onInput={(e) => set('name', (e.target as HTMLInputElement).value)}
          />
          {f.kind === 'organisation' && (
            <TextField
              label="Organisation"
              name="organisationName"
              value={f.organisationName}
              invalid={!!err('organisationName')}
              error={err('organisationName')}
              onInput={(e) => set('organisationName', (e.target as HTMLInputElement).value)}
            />
          )}
          <TextField
            label="Email"
            name="email"
            type="email"
            value={f.email}
            invalid={!!err('email')}
            error={err('email')}
            onInput={(e) => set('email', (e.target as HTMLInputElement).value)}
          />
        </div>
        <ChipGroup label="Membership" value={f.level} onChange={(v) => set('level', v)} options={TIER_KEYS.map((k) => ({ value: k, label: TIERS[k].name }))} />
        <ChipGroup
          label="Billing"
          value={f.cycle}
          onChange={(v) => set('cycle', v)}
          options={CYCLES.map((c) => ({ value: c.value, label: `${c.label}, ${feeLabel(TIERS[f.level], c.value)}` }))}
        />
        <TextField
          label="Paid term started"
          hint={term ? `Paid until ${longDate(lastDay(term.end))}. Their first automatic payment would be on ${longDate(term.end)}.` : 'The month their paid term began.'}
          name="startMonth"
          type="month"
          value={f.startMonth}
          invalid={!!err('startMonth')}
          error={err('startMonth')}
          onInput={(e) => set('startMonth', (e.target as HTMLInputElement).value)}
          class="max-w-sm"
        />
        <TextArea label="Notes for the board (optional)" name="notes" rows={2} value={f.notes} onInput={(e) => set('notes', (e.target as HTMLTextAreaElement).value)} />
        <Checkbox
          label="Email them their certificate and the link to set up automatic payment"
          checked={f.sendEmail}
          onChange={(e) => set('sendEmail', (e.target as HTMLInputElement).checked)}
        />
        {error && !error.field && <Notice tone="danger" live title={error.message} />}
        {done && <Notice tone="success" live title={done} />}
        <div class="flex flex-wrap gap-3">
          <SubmitButton busy={busy}>{busy ? 'Adding…' : 'Add member'}</SubmitButton>
          {error?.memberId && (
            <Button variant="secondary" onClick={() => onOpen(error.memberId!)}>
              Open their record
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}

function ChangeEmail({ id, m, onDone, onSignedOut }: { id: string; m: AdminMember; onDone: (notice: string) => void; onSignedOut: () => void }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  if (!open)
    return (
      <Button variant="secondary" class="self-start" onClick={() => setOpen(true)}>
        Change email
      </Button>
    );
  return (
    <form
      class="bg-white rounded-(--radius-nested) p-card-md flex flex-col gap-4"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError(null);
        const { status, body } = await api<{ stripeUpdated?: boolean; notified?: { previous: boolean; next: boolean }; field?: string }>(
          `/api/membership/admin/members/${id}/email`,
          { method: 'POST', body: JSON.stringify({ email }) },
        );
        setBusy(false);
        if (status === 401) return onSignedOut();
        if (status !== 200) return setError({ field: body.field, message: body.error ?? 'Could not change the email.' });
        setOpen(false);
        setEmail('');
        const pending = [!body.notified?.previous && 'the previous address', !body.notified?.next && 'the new address'].filter(Boolean).join(' and ');
        const told = pending ? ` Notification is pending for ${pending}.` : ' Both addresses were emailed.';
        onDone(`Email changed. ${m.name} signs in with the new address from now on.${told}${body.stripeUpdated ? '' : ' The billing email update is pending.'}`);
      }}
    >
      <p class="m-0 text-compact">
        For when {m.name} asked the board to use another address. {m.email} stops opening the membership, and the new address is linked when they sign in with it. Both addresses
        get an email about the change.
      </p>
      <TextField
        label="New email"
        name="email"
        type="email"
        value={email}
        invalid={!!error?.field}
        error={error?.field ? error.message : undefined}
        onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
        class="max-w-form"
      />
      {error && !error.field && <Notice tone="danger" live title={error.message} />}
      <div class="flex flex-wrap gap-3">
        <SubmitButton busy={busy}>{busy ? 'Changing…' : 'Change email'}</SubmitButton>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function RecordPayment({ id, m, onDone, onSignedOut }: { id: string; m: AdminMember; onDone: (notice: string) => void; onSignedOut: () => void }) {
  const [open, setOpen] = useState(false);
  const [startMonth, setStartMonth] = useState((m.paidUntil ?? new Date().toISOString()).slice(0, 7));
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const term = /^\d{4}-\d{2}$/.test(startMonth) ? manualTerm(startMonth, m.cycle) : null;
  const ran = m.paidUntil && m.paidUntil <= new Date().toISOString().slice(0, 10);
  return (
    <div class="flex flex-col gap-3">
      {ran && (
        <p class="m-0 text-body">The paid term ended on {paidThrough(m.paidUntil)}. Record the next payment when it comes. The site does not end the membership by itself.</p>
      )}
      {!open ? (
        <Button variant={ran ? 'primary' : 'secondary'} class="self-start" onClick={() => setOpen(true)}>
          Record a payment
        </Button>
      ) : (
        <form
          class="bg-white rounded-(--radius-nested) p-card-md flex flex-col gap-4"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            setError(null);
            const { status, body } = await api<{ certificate?: { number: string }; emailed?: boolean; field?: string }>(`/api/membership/admin/members/${id}/manual-payment`, {
              method: 'POST',
              body: JSON.stringify({ startMonth, sendEmail }),
            });
            setBusy(false);
            if (status === 401) return onSignedOut();
            if (status !== 200) return setError({ field: body.field, message: body.error ?? 'Could not record the payment.' });
            setOpen(false);
            onDone(
              `Payment recorded, certificate ${body.certificate?.number}.${body.emailed ? ` Emailed to ${m.email}.` : sendEmail ? ' The email was not sent: write to them by hand.' : ''}`,
            );
          }}
        >
          <p class="m-0 text-compact">
            For a payment {m.name} made by cash or bank transfer for the next term ({m.levelName}, {m.cycle}).
          </p>
          <TextField
            label="Paid term starts"
            hint={term ? `Paid until ${longDate(lastDay(term.end))}.` : 'The month the paid term begins.'}
            name="startMonth"
            type="month"
            value={startMonth}
            invalid={error?.field === 'startMonth'}
            error={error?.field === 'startMonth' ? error.message : undefined}
            onInput={(e) => setStartMonth((e.target as HTMLInputElement).value)}
            class="max-w-sm"
          />
          <Checkbox label="Email them the certificate" checked={sendEmail} onChange={(e) => setSendEmail((e.target as HTMLInputElement).checked)} />
          {error && !error.field && <Notice tone="danger" live title={error.message} />}
          <div class="flex flex-wrap gap-3">
            <SubmitButton busy={busy}>{busy ? 'Recording…' : 'Record payment'}</SubmitButton>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * For a member who resigned to the board directly (email, in person): recorded like a resignation
 * on the account page, so renewal stops and the member gets their written copy (owner, 11th November 2026).
 */
function RecordResignation({
  id,
  name,
  onDone,
  onError,
  onSignedOut,
}: {
  id: string;
  name: string;
  onDone: (notice: string) => void;
  onError: (error: string) => void;
  onSignedOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reasons, setReasons] = useState<ResignReason[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <Button variant="secondary" class="self-start" onClick={() => setOpen(true)}>
        Record a resignation
      </Button>
    );
  return (
    <div class="bg-white rounded-(--radius-nested) p-card-md flex flex-col gap-4">
      <p class="m-0 text-compact">
        For when {name} resigned to the board directly. Renewal stops at once, {name} gets the written copy by email, and the resignation then waits for confirmation as usual.
      </p>
      <ChoiceGroup legend="Reasons (optional)" class="flex flex-col gap-2">
        {RESIGN_REASONS.map((r) => (
          <label key={r.value} class={optionClass(false, 'self-start')}>
            <input
              type="checkbox"
              value={r.value}
              checked={reasons.includes(r.value)}
              onChange={() => setReasons((rs) => (rs.includes(r.value) ? rs.filter((x) => x !== r.value) : [...rs, r.value]))}
              class={optionInput}
            />
            {r.label}
          </label>
        ))}
      </ChoiceGroup>
      <TextArea label="What they said (optional)" rows={3} value={note} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} />
      <div class="flex flex-wrap gap-3">
        <Button
          variant="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const { status, body } = await api(`/api/membership/admin/members/${id}/resign`, { method: 'POST', body: JSON.stringify({ reasons, note }) });
            setBusy(false);
            if (status === 401) return onSignedOut();
            if (status !== 200) return onError(body.error ?? 'Could not record the resignation.');
            setOpen(false);
            onDone(`Resignation recorded. ${name} was emailed a copy. Confirm it below.`);
          }}
        >
          {busy ? 'Recording…' : 'Record resignation'}
        </Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
