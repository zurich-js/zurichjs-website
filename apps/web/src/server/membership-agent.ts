/**
 * Membership for the Slack agent (owner, 10th November 2026): organisers ask the bot
 * about members in the organisers' channel ("who is resigning?", "is Ada paid up?").
 *
 *   - Read-only tools. The model can look members up; it cannot change a membership.
 *     Changes are buttons on member cards (Confirm resignation, Undo), deterministic
 *     code in membership-slack.ts that only the approvers can press.
 *   - Migrating a member who pays by cash or bank transfer is a form behind a button
 *     (membership-migration.ts). The model only offers it, with no details.
 *   - Reminding someone to set up automatic payment and deleting a sign-up that never paid are
 *     cards with a button (membership-actions.ts). The model only offers them.
 *   - What the model sees is kept small, because it goes to the model provider: name,
 *     organisation, level, cycle, status and dates. No email addresses, no notes, no
 *     Stripe ids. The cards under the reply (built here, not by the model) show the email.
 *   - Member lists with email addresses (owner, 22nd December 2026) are allowed because the
 *     organisers' channel is private. The model picks who is on the list; this code posts it
 *     in the thread. The model gets the count only, also in later turns.
 */
import { tool, z, type ToolSet } from '@zurichjs/agent';
import { LEVEL_KEYS, isMember, levelInfo, resignationState, type Member, type MemberStore, type Status } from '@zurichjs/membership';
import { lastDay, longDate, shortDateTime } from './dates.ts';
import { FORMAT_FIELDS, formatProblem, formattedMemberMessages, statusText, type MemberFormat } from './membership-format.ts';
import { whyNot, type MemberAction } from './membership-actions.ts';
import { resignationLabel } from './membership.ts';
import { CONFIRM_RESIGNATION, UNDO_RESIGNATION, esc, type SlackBlock } from './membership-slack.ts';

const STATUSES = ['pending', 'active', 'past_due', 'imported_manual', 'resigning', 'ended'] as const satisfies readonly Status[];
const MAX_RESULTS = 15;
/** Cards under one reply; more would bury the answer. */
const MAX_CARDS = 5;
/** Slack refuses a section over 3000 characters; a longer list becomes several messages. */
const MAX_SECTION = 2900;

export const MEMBERSHIP_INSTRUCTIONS = `Membership (the Swiss JavaScript Group, the association behind ZurichJS):
- You can also answer organisers' questions about members with membershipOverview and findMembers. These only read. You cannot change a membership: confirming or undoing a resignation is done with the buttons on the member cards that appear under your reply, and only the membership approvers can press them. Never claim you changed a membership.
- When someone wants to migrate, move or add a member who pays by cash, on paper or by bank transfer, call offerMemberMigration. It puts a button to a form under your reply, for the membership approvers. The form asks for everything and shows a preview before anything is saved or sent. Never ask for the member's details in the thread and never repeat an email address from it. Do not say anyone was migrated: the outcome is posted in the thread.
- To remind a member who pays by cash or bank transfer to set up automatic payment, or to delete a pending sign-up that never paid, find the member first, then call offerMemberAction with their ref, once per member. It puts a card with a button under your reply; a membership approver presses and confirms it. Only offer what was asked for, and if more than one person fits, ask which one. Say the button is there, never that anyone was emailed or deleted: the outcome is posted in the thread. Members who paid cannot be deleted.
- Statuses: pending (signed up, not paid yet), active, past due (a payment failed; Stripe retries), paid manually (cash/bank; pays outside Stripe), resignation with the board (waiting for the board to confirm), resignation confirmed (ends with the paid period), ended.
- When someone asks for a list of members, for email addresses or for one member's email, call postMemberList. It posts name, organisation, email, level, status and dates in this thread, right after your reply. This is allowed: the channel is private. Without statuses it lists current members. Do not refuse, and do not repeat the list in your reply: say in one line what it contains, with the count the tool gave you.
- When they want to copy or paste member data, or ask for it in some format ("a list of the emails", "comma separated", "name and email", CSV, JSON, a table), call postMemberList with a format. You write the template for one member and code fills in the addresses, so you can deliver every format. Never answer that they can copy from the list above, or send them to the admin area instead. Choose the obvious format and do not ask: for only email addresses, row "{email}" with a comma and a space between, which pastes into an email. For "as CSV" or a new format of a list posted before, call it again with the same filters.
- You do not see the email addresses yourself, on purpose, so never write one or guess one. Notes, payment details, dates of birth, postal addresses and phone numbers are not on the list: they are in the admin area at /admin/memberships, which also exports all members as CSV.
- Keep member answers short: names, status and the relevant date. Do not name more members than asked for. Membership data is personal: only discuss it here, in the organisers' channel.`;

/** What the model may see of a member. */
const forModel = (m: Member) => ({
  ref: m.id,
  name: m.name,
  organisation: m.organisationName,
  level: levelInfo(m.level).name,
  cycle: m.cycle,
  status: resignationLabel(m) ?? m.status.replace('_', ' '),
  paidUntil: m.paidUntil ? longDate(lastDay(m.paidUntil)) : null,
  memberSince: m.joinedAt ? longDate(m.joinedAt) : null,
  payment: m.paymentMode === 'manual' ? 'manually (cash/bank)' : 'automatic (Stripe)',
  resignedOn: m.resignedAt ? longDate(m.resignedAt) : null,
  resignationConfirmedOn: m.resignationConfirmedAt ? longDate(m.resignationConfirmedAt) : null,
});

/** Members the tools surfaced, for the cards under the reply (resigning ones get the buttons). */
export class MemberCards {
  private readonly seen = new Map<string, Member>();
  /** The migration form's button goes under the reply. */
  migration = false;
  found = (id: string) => this.seen.get(id);
  private readonly listed = new Map<string, Member>();
  /** The same data as text to copy, in the format asked for. */
  readonly formatted: ReturnType<typeof formattedMemberMessages> = [];
  private readonly offers = new Map<string, { action: MemberAction; member: Member }>();
  /** Offers a reminder or a deletion; false when the reply is full. */
  offer(action: MemberAction, member: Member): boolean {
    const key = `${action}:${member.id}`;
    if (!this.offers.has(key) && this.offers.size >= MAX_CARDS) return false;
    this.offers.set(key, { action, member });
    return true;
  }
  offered = () => [...this.offers.values()];
  /** Members someone asked to see with their email addresses. */
  addToList(members: Member[]) {
    for (const m of members) this.listed.set(m.id, m);
  }
  /** The member list to post after the reply, by name. */
  memberList = () => [...this.listed.values()].sort((a, b) => a.name.localeCompare(b.name));
  add(members: Member[]) {
    for (const m of members) this.seen.set(m.id, m);
  }
  /** The resigning members found this turn: the ones a card with buttons helps with. */
  list = () => [...this.seen.values()].filter((m) => m.status === 'resigning').slice(0, MAX_CARDS);
}

export function membershipTools(store: MemberStore, cards: MemberCards): ToolSet {
  return {
    membershipOverview: tool({
      description: 'How many members there are, and how many in each status (including resignations waiting for the board and confirmed ones).',
      inputSchema: z.object({}),
      execute: async () => {
        const all = await store.search({ limit: 5000 });
        const byStatus = Object.fromEntries(STATUSES.map((s) => [s, all.filter((m) => m.status === s).length]));
        const resigning = all.filter((m) => m.status === 'resigning');
        return {
          members: all.filter((m) => isMember(m.status)).length,
          byStatus,
          resignationsWaitingForBoard: resigning.filter((m) => resignationState(m) === 'waiting').length,
          resignationsConfirmed: resigning.filter((m) => resignationState(m) === 'confirmed').length,
          note: 'Members = active, past due, paid manually (cash/bank) and resigning (still members until their paid period ends).',
        };
      },
    }),
    offerMemberMigration: tool({
      description: 'Puts a button under your reply that opens the form to move a member who pays by cash or bank transfer onto the website. Takes no details; it changes nothing.',
      inputSchema: z.object({}),
      execute: async () => {
        cards.migration = true;
        return { offered: true };
      },
    }),
    offerMemberAction: tool({
      description:
        'Puts a card with a button under your reply: remind a member who pays by cash or bank transfer to set up automatic payment, or delete a pending sign-up that never paid. It sends and deletes nothing.',
      inputSchema: z.object({
        action: z.enum(['remind', 'delete']),
        ref: z.string().min(1).describe('The ref of the member, from findMembers in this turn'),
      }),
      execute: async ({ action, ref }) => {
        const m = cards.found(ref);
        if (!m) return { offered: false, why: 'Unknown ref. Find the member with findMembers first.' };
        const why = whyNot(action, m) ?? (cards.offer(action, m) ? null : `At most ${MAX_CARDS} cards fit under one reply. Offer the rest in the next one.`);
        return why ? { offered: false, why } : { offered: true, name: m.name };
      },
    }),
    postMemberList: tool({
      description:
        'Posts members with their email addresses in the thread, after your reply: all current members, or only those matching the filters. As a list to read, or with `format` as text to copy in any format. You get the count, not the addresses.',
      inputSchema: z.object({
        query: z.string().min(2).optional().describe('Part of a name, organisation or email address'),
        statuses: z.array(z.enum(STATUSES)).min(1).optional().describe('Only these statuses. Default: current members (active, past due, paid manually, resigning)'),
        levels: z.array(z.enum(LEVEL_KEYS)).min(1).optional().describe('Only these membership levels'),
        format: z
          .object({
            row: z
              .string()
              .min(1)
              .max(500)
              .describe(
                `Template for one member. Placeholders: ${FORMAT_FIELDS.map((f) => `{${f}}`).join(', ')}. Examples: "{email}", "{name} <{email}>", "- {firstName}: {level}"`,
              ),
            separator: z.string().max(20).default('\n').describe('Between two members, e.g. a line break or ", "'),
            before: z.string().max(500).default('').describe('Before the first member, e.g. a CSV header line with its line break, or "["'),
            after: z.string().max(500).default('').describe('After the last member, e.g. "]"'),
            escape: z
              .enum(['none', 'csv', 'json'])
              .default('none')
              .describe('csv quotes values where needed. json writes each value as a JSON string with its quotes, or null: write {"email": {email}}'),
          })
          .optional()
          .describe('Posts text to copy in exactly this format, instead of the list'),
        sortBy: z.enum(['name', 'paidUntil', 'memberSince']).default('name').describe('Only with format; the list is by name'),
      }),
      execute: async ({ query, statuses, levels, format, sortBy }) => {
        const problem = format && formatProblem(format as MemberFormat);
        if (problem) return { posted: false, why: problem };
        // One query per status, since the store returns at most 1000 rows per query.
        const perStatus = await Promise.all([...new Set(statuses ?? STATUSES.filter(isMember))].map((status) => store.search({ q: query, status, limit: 1000 })));
        const found = perStatus.flat().filter((m) => !levels || levels.includes(m.level));
        if (format) {
          const key = (m: Member) => (sortBy === 'paidUntil' ? m.paidUntil : sortBy === 'memberSince' ? m.joinedAt : null) ?? '';
          found.sort((a, b) => key(a).localeCompare(key(b)) || a.name.localeCompare(b.name));
          cards.formatted.push(...formattedMemberMessages(found, format as MemberFormat));
        } else cards.addToList(found);
        return { count: found.length, posted: found.length > 0 };
      },
    }),
    findMembers: tool({
      description: `Finds members by name, organisation or email (query), and/or by status. Newest first, at most ${MAX_RESULTS}. Resigning members found here get a card with Confirm and Undo buttons under your reply.`,
      inputSchema: z.object({
        query: z.string().min(2).optional().describe('Part of a name, organisation or email address'),
        status: z.enum(STATUSES).optional().describe('Only members in this status'),
      }),
      execute: async ({ query, status }) => {
        const found = await store.search({ q: query, status, limit: MAX_RESULTS + 1 });
        cards.add(found.slice(0, MAX_RESULTS));
        return { count: Math.min(found.length, MAX_RESULTS), more: found.length > MAX_RESULTS, members: found.slice(0, MAX_RESULTS).map(forModel) };
      },
    }),
  };
}

/**
 * The member list as Slack messages for the thread. The addresses are only in the blocks:
 * a later turn reads the thread's `text` (threadToMessages), so they never reach the model.
 */
export function memberListMessages(members: Member[]): { text: string; blocks: SlackBlock[] }[] {
  const chunks: string[] = [];
  for (const m of members) {
    const about = [
      m.organisationName ? esc(m.organisationName) : null,
      esc(m.email),
      `${levelInfo(m.level).name} ${m.cycle}`,
      statusText(m),
      m.paidUntil ? `paid until ${longDate(lastDay(m.paidUntil))}` : null,
    ].filter(Boolean);
    const line = `• *${esc(m.name)}*: ${about.join(', ')}`;
    const last = chunks.at(-1);
    if (last !== undefined && last.length + line.length + 1 <= MAX_SECTION) chunks[chunks.length - 1] = `${last}\n${line}`;
    else chunks.push(line);
  }
  return chunks.map((chunk, i) => ({
    text: `Member list with email addresses, ${members.length} ${members.length === 1 ? 'member' : 'members'}${chunks.length > 1 ? ` (${i + 1} of ${chunks.length})` : ''}`,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: chunk } }],
  }));
}

/**
 * The cards under the agent's reply: one per resigning member, with Confirm resignation
 * (while it waits for the board) and Undo. Button values are `agent:<member id>`, so
 * the click handler answers in the thread instead of rewriting this message.
 */
export function memberCardBlocks(members: Member[]): SlackBlock[] {
  return members.flatMap((m) => {
    const state = resignationState(m);
    const when =
      state === 'confirmed'
        ? `Confirmed ${m.resignationConfirmedAt ? shortDateTime(m.resignationConfirmedAt) : ''}`.trim()
        : `Requested ${m.resignedAt ? shortDateTime(m.resignedAt) : ''}, waiting for the board`.replace(/ ,/, ',');
    const paid = m.paidUntil ? `, paid until ${longDate(lastDay(m.paidUntil))}` : '';
    return [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${esc(m.name)}*${m.organisationName ? ` for *${esc(m.organisationName)}*` : ''} (${esc(m.email)})\n${levelInfo(m.level).name}, ${m.cycle}${paid}\n_${when}_`,
        },
      },
      {
        type: 'actions',
        block_id: `member_${m.id}`,
        elements: [
          ...(state === 'waiting'
            ? [
                {
                  type: 'button',
                  style: 'primary',
                  action_id: CONFIRM_RESIGNATION,
                  value: `agent:${m.id}`,
                  text: { type: 'plain_text', text: 'Confirm resignation' },
                  confirm: {
                    title: { type: 'plain_text', text: 'Confirm this resignation?' },
                    text: { type: 'mrkdwn', text: `${esc(m.name)}'s membership then ends with the paid period. They are emailed.` },
                    confirm: { type: 'plain_text', text: 'Confirm' },
                    deny: { type: 'plain_text', text: 'Cancel' },
                  },
                },
              ]
            : []),
          {
            type: 'button',
            action_id: UNDO_RESIGNATION,
            value: `agent:${m.id}`,
            text: { type: 'plain_text', text: 'Undo resignation' },
            confirm: {
              title: { type: 'plain_text', text: 'Undo this resignation?' },
              text: {
                type: 'mrkdwn',
                text: `Only when ${esc(m.name)} asked for it. The membership continues${m.stripeSubscriptionId ? ' and renews as before' : ''}. They are emailed.`,
              },
              confirm: { type: 'plain_text', text: 'Undo' },
              deny: { type: 'plain_text', text: 'Cancel' },
            },
          },
        ],
      },
    ];
  });
}
