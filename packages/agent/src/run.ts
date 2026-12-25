/** One agent turn: thread so far → model with the tools → reply text and the drafts it changed. */
import { generateText, stepCountIs, tool, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';
import { ChangeLog, type DraftChange } from './drafts.ts';
import { quietMrkdwn } from './mrkdwn.ts';
import { z } from 'zod';
import { systemPrompt } from './prompt.ts';
import { copyableText, type Copyable } from './copyable.ts';
import type { ContentStore } from './store.ts';
import { buildTools } from './tools.ts';

/** Well inside the 15 minutes of a Netlify Background Function, so there is time left to answer. */
const TIMEOUT = { totalMs: 10 * 60_000, stepMs: 3 * 60_000 };
const DRAIN_MS = 30_000;

export interface TurnInput {
  model: LanguageModel;
  store: ContentStore;
  /** The conversation so far, oldest first. */
  messages: ModelMessage[];
  now?: () => Date;
  /** Upper bound on model ↔ tool round trips per turn. */
  maxSteps?: number;
  /** More tools from the host (e.g. the site's read-only membership lookups), with their instructions. */
  extra?: { tools: ToolSet; instructions: string };
}

export interface TurnResult {
  text: string;
  changes: DraftChange[];
  /** The model failed after it had changed drafts: they are in `changes`, so they still get their buttons. */
  error?: unknown;
  /** Texts someone asked to copy, to post after the reply (copyMessages). */
  copies: Copyable[];
}

/**
 * The SDK runs the tool calls of one step at the same time. Ours read a draft, then write it, so
 * two on the same meetup would lose one of the changes. After a timeout, none that waits still starts.
 */
function oneAtATime(tools: ToolSet): { tools: ToolSet; idle: () => Promise<unknown> } {
  let last: Promise<unknown> = Promise.resolve();
  const queue = Object.fromEntries(
    Object.entries(tools).map(([name, t]) => {
      const { execute } = t;
      if (!execute) return [name, t];
      const queued: typeof execute = (input, options) => {
        const run = last.then(() => {
          options.abortSignal?.throwIfAborted();
          return execute(input, options);
        });
        last = run.catch(() => undefined);
        return run;
      };
      return [name, { ...t, execute: queued }];
    }),
  );
  return { tools: queue, idle: () => last };
}

export async function runTurn({ model, store, messages, now = () => new Date(), maxSteps = 15, extra }: TurnInput): Promise<TurnResult> {
  const log = new ChangeLog();
  const copies: Copyable[] = [];
  const postCopyable = tool({
    description: 'Posts a text to copy after your reply: exactly this text, in a code block with a button that opens it for copying.',
    inputSchema: z.object({
      title: z.string().min(1).max(150).describe('What it is, e.g. "Talks in December, as CSV"'),
      text: z.string().min(1).describe('Exactly what to copy, in the format asked for. No Slack formatting, no code fence.'),
    }),
    execute: async ({ title, text }) => {
      copies.push(copyableText(title, text));
      return { posted: true };
    },
  });
  const { tools, idle } = oneAtATime({ ...buildTools(store, log, now), postCopyable, ...extra?.tools });
  try {
    const result = await generateText({
      model,
      system: systemPrompt(now(), extra?.instructions),
      messages,
      tools,
      stopWhen: stepCountIs(maxSteps),
      timeout: TIMEOUT,
    });
    const changes = log.list();
    // Still asking for tools: the step limit stopped it, so what it wrote is not the end of the work.
    if (result.finishReason === 'tool-calls')
      return {
        text: `I stopped before I was finished: this took too many steps. ${changes.length ? 'What I changed so far is below. ' : ''}Mention me again with what is left.`,
        changes,
        copies,
      };
    const text =
      result.text.trim() ||
      (changes.length ? 'Done. Here are the draft changes:' : copies.length ? 'Here it is, ready to copy:' : 'I could not finish that. Could you rephrase or give more detail?');
    return { text: quietMrkdwn(text), changes, copies };
  } catch (error) {
    // A write that was under way when the time ran out still lands: wait for it, so it is on the card.
    await Promise.race([idle(), new Promise((r) => setTimeout(r, DRAIN_MS).unref())]);
    const changes = log.list();
    if (!changes.length) throw error;
    return {
      text: 'Something went wrong before I was finished. What I changed so far is below; check it before you publish, and mention me again with what is left.',
      changes,
      copies,
      error,
    };
  }
}
