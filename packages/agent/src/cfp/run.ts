/** One CFP bot turn: the speaker's thread → the model with the four tools → the reply and what changed. */
import { generateText, stepCountIs, type LanguageModel, type ModelMessage } from 'ai';
import { cfpSystemPrompt } from './prompt.ts';
import type { CfpDraft, CfpStore } from './store.ts';
import { CfpTurnState, buildCfpTools } from './tools.ts';

export interface CfpTurnInput {
  model: LanguageModel;
  store: CfpStore;
  /** The speaker's draft. Its owner comes from the verified Slack event. */
  draft: CfpDraft;
  messages: ModelMessage[];
  maxSteps?: number;
  /** Called before every model call, for the daily cap: also counts the calls of a turn that fails. */
  onModelCall?: () => void;
}

export interface CfpTurnResult {
  text: string;
  /** The draft after the turn; null when discarded. */
  draft: CfpDraft | null;
  changed: boolean;
  /** submitMyDraft was called on a complete draft: show the private confirmation. */
  confirm: boolean;
  discarded: boolean;
  /** The model failed after a tool had changed, confirmed or deleted the draft: the rest of the result still holds. */
  error?: unknown;
}

export async function runCfpTurn({ model, store, draft, messages, maxSteps = 5, onModelCall }: CfpTurnInput): Promise<CfpTurnResult> {
  const state = new CfpTurnState(draft);
  let reply = '';
  let error: unknown;
  try {
    const result = await generateText({
      model,
      system: cfpSystemPrompt(),
      messages,
      tools: buildCfpTools(store, state),
      stopWhen: stepCountIs(maxSteps),
      maxOutputTokens: 800,
      timeout: { totalMs: 3 * 60_000 },
      prepareStep: () => void onModelCall?.(),
    });
    reply = result.text.trim();
  } catch (err) {
    if (!state.changed && !state.confirm && !state.discarded) throw err;
    error = err;
  }
  const text =
    reply ||
    (state.discarded
      ? 'Done, I deleted your draft. Mention me in a new message whenever you want to start again.'
      : state.confirm
        ? 'Here is your draft. Check the message only you can see, then press Submit.'
        : error
          ? 'Something went wrong on my side, but your draft is saved. Send me your last message again if something is missing.'
          : 'Sorry, I did not get that. What is your talk about?');
  return { text, draft: state.draft, changed: state.changed, confirm: state.confirm, discarded: state.discarded, ...(error ? { error } : {}) };
}
