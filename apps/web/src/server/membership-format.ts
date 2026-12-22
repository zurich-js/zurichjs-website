/**
 * Member data in whatever format someone asks for in Slack. The model writes a template for one row
 * ("{email}", "{name} <{email}>"); this code fills it in, so no email address reaches the model.
 */
import { copyMessages } from '@zurichjs/agent';
import { label, levelInfo, type Member } from '@zurichjs/membership';
import { csvCell } from './admin-views.ts';
import { lastDay, longDate } from './dates.ts';
import { resignationLabel } from './membership.ts';

export const statusText = (m: Member) => resignationLabel(m) ?? label(m.status);

/** What a template may use. Notes, payment ids and the member register stay out of Slack. */
const FIELDS: Record<string, (m: Member) => string | null> = {
  name: (m) => m.name,
  firstName: (m) => m.name.trim().split(/\s+/)[0]!,
  lastName: (m) => m.name.trim().split(/\s+/).slice(1).join(' '),
  organisation: (m) => m.organisationName,
  email: (m) => m.email,
  level: (m) => levelInfo(m.level).name,
  cycle: (m) => m.cycle,
  status: statusText,
  payment: (m) => (m.paymentMode === 'manual' ? 'cash or bank transfer' : 'automatic'),
  paidUntil: (m) => (m.paidUntil ? longDate(lastDay(m.paidUntil)) : null),
  paidUntilIso: (m) => (m.paidUntil ? lastDay(m.paidUntil) : null),
  memberSince: (m) => (m.joinedAt ? longDate(m.joinedAt) : null),
  memberSinceIso: (m) => m.joinedAt,
};
export const FORMAT_FIELDS = Object.keys(FIELDS);
const PLACEHOLDER = /\{([A-Za-z]+)\}/g;

const ESCAPES = { none: (v: string | null) => v ?? '', csv: csvCell, json: (v: string | null) => JSON.stringify(v) };

export interface MemberFormat {
  row: string;
  separator: string;
  before: string;
  after: string;
  escape: keyof typeof ESCAPES;
}

/** Why the template cannot be used, for the model to correct; or null. */
export function formatProblem({ row }: MemberFormat): string | null {
  const used = [...row.matchAll(PLACEHOLDER)].map((x) => x[1]!);
  const unknown = used.filter((f) => !Object.hasOwn(FIELDS, f));
  if (used.length && !unknown.length) return null;
  return `${unknown.length ? `Unknown: ${unknown.map((f) => `{${f}}`).join(', ')}` : 'The row has no placeholder'}. Available: ${FORMAT_FIELDS.map((f) => `{${f}}`).join(', ')}.`;
}

export function formattedMemberMessages(members: Member[], f: MemberFormat) {
  const rows = members.map((m) => f.row.replace(PLACEHOLDER, (_, field: string) => ESCAPES[f.escape](FIELDS[field]!(m))));
  const pieces = rows.map((r, i) => `${i ? '' : f.before}${r}${i < rows.length - 1 ? f.separator : f.after}`);
  return copyMessages({ title: `Text to copy, ${members.length} ${members.length === 1 ? 'member' : 'members'}`, pieces });
}
