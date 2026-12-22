/** Text that goes into Slack, or comes back from it. No imports, so both bots and the site can use it. */

/** Slack mrkdwn needs &, < and > escaped in text that came from people. */
export const escMrkdwn = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The model's own mrkdwn: links and mentions of a person work, <!channel>, <!here> and groups do not. */
export const quietMrkdwn = (s: string) => s.replace(/<!/g, '&lt;!');

/** "ada@example.com" → "a•••@example.com", for a card where a person checks the address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${email[0]}•••${email.slice(at)}`;
}

/** Removes every address, also in Slack's <mailto:a@b.ch|a@b.ch> form. */
export const redactEmails = (s: string) =>
  s.replace(/<mailto:[^>]*>/gi, '[email]').replace(/[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}(?:xn--[a-z0-9-]{2,59}|\p{L}{2,24})/giu, '[email]');

/** At most `max` characters, never ending inside an escaped character. */
export const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).replace(/&[a-z]*$/, '')}…`);
