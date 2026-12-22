/**
 * Text to copy out of Slack: a code block holding exactly the text, and a button that opens it in a
 * window with one text field, to select all and copy (also on a phone or tablet). Slack has no button
 * that writes to the clipboard. The window reads the text from the message, so nothing is stored.
 *
 * The text is only in the message's blocks. A later turn reads the thread's `text` (threadToMessages),
 * so personal data that code puts here never reaches the model.
 */
import { quietMrkdwn } from './mrkdwn.ts';

export const OPEN_COPY = 'copy_open';
/** Slack's text field holds 3000 characters; a longer text becomes several messages. */
const MAX_COPY = 2900;

export interface Copyable {
  /** What it is, shown above the text and to the model in later turns. No personal data. */
  title: string;
  /** Pieces that stay whole when a long text is split (rows, lines), with their separators. */
  pieces: string[];
}

export const copyableText = (title: string, text: string): Copyable => ({ title, pieces: text.split(/(?<=\n)/) });

/** One message per 2900 characters, each with its own button. */
export function copyMessages({ title, pieces }: Copyable): { text: string; blocks: { type: string; [k: string]: unknown }[] }[] {
  const parts: string[] = [];
  for (const piece of pieces)
    for (let i = 0; i < piece.length; i += MAX_COPY) {
      const s = piece.slice(i, i + MAX_COPY);
      const last = parts.at(-1);
      if (last !== undefined && last.length + s.length <= MAX_COPY) parts[parts.length - 1] = last + s;
      else parts.push(s);
    }
  return parts.map((part, i) => {
    const label = `${title.slice(0, 200)}${parts.length > 1 ? ` (${i + 1} of ${parts.length})` : ''}`;
    return {
      text: quietMrkdwn(label),
      blocks: [
        { type: 'context', elements: [{ type: 'plain_text', text: label }] },
        // Not a mrkdwn code block: here Slack shows <, &, ` and addresses as they are.
        { type: 'rich_text', elements: [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text: part.trimEnd() }] }] },
        { type: 'actions', elements: [{ type: 'button', action_id: OPEN_COPY, value: 'open', text: { type: 'plain_text', text: 'Open to copy' } }] },
      ],
    };
  });
}

interface RichText {
  type: string;
  text?: string;
  url?: string;
  elements?: RichText[];
}

/** The window for a pressed button, from the message it is on; null when that message has no text to copy. */
export function copyView(blocks: unknown[] | undefined): unknown {
  const block = (blocks as RichText[] | undefined)?.find((b) => b.type === 'rich_text')?.elements?.find((e) => e.type === 'rich_text_preformatted');
  // Slack may send <, > and & back as entities.
  const text = block?.elements
    ?.map((e) => e.text ?? e.url ?? '')
    .join('')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  if (!text) return null;
  return {
    type: 'modal',
    title: { type: 'plain_text', text: 'Copy' },
    // Slack wants a submit button next to a text field; it only closes the window.
    submit: { type: 'plain_text', text: 'Done' },
    blocks: [
      {
        type: 'input',
        block_id: 'copy',
        optional: true,
        label: { type: 'plain_text', text: 'Select all, then copy' },
        element: { type: 'plain_text_input', action_id: 'text', multiline: true, initial_value: text },
      },
    ],
  };
}
