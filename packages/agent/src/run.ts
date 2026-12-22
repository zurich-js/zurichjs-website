/** One agent turn: thread so far → model with the tools → reply text and the drafts it changed. */
import { generateText, stepCountIs, tool, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';
import { z } from 'zod';
import { systemPrompt } from './prompt.ts';
import { copyableText, type Copyable } from './copyable.ts';
import type { ContentStore } from './store.ts';
import { ChangeLog, buildTools, type DraftChange } from './tools.ts';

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
  /** Texts someone asked to copy, to post after the reply (copyMessages). */
  copies: Copyable[];
}

export async function runTurn({ model, store, messages, now = () => new Date(), maxSteps = 8, extra }: TurnInput): Promise<TurnResult> {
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
  const result = await generateText({
    model,
    system: systemPrompt(now(), extra?.instructions),
    messages,
    tools: { ...buildTools(store, log, now), postCopyable, ...extra?.tools },
    stopWhen: stepCountIs(maxSteps),
  });
  const text =
    result.text.trim() ||
    (log.list().length ? 'Done. Here are the draft changes:' : copies.length ? 'Here it is, ready to copy:' : 'I could not finish that. Could you rephrase or give more detail?');
  return { text, changes: log.list(), copies };
}
