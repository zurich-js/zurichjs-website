import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import { statusClass, statusIcon, statusTitle, type StatusTone } from '../recipes.ts';

interface Props {
  tone: StatusTone;
  title: string;
  text?: ComponentChildren;
  /** The text is announced when it appears: the answer to something the reader just did. */
  live?: boolean;
  /** The one thing to do: one Button in the look of `statusButton(tone)`, and at most one quieter one. */
  children?: ComponentChildren;
  /** Layout only. */
  class?: string;
}

/**
 * The state of an account and the one thing to do, first on its page. The tone's icon shape and the title say it too,
 * so colour is never the only sign. It does not wait for a scroll reveal: it is why the reader came.
 */
export function StatusBanner({ tone, title, text, live, children, class: extra }: Props) {
  const id = useId();
  const icon = statusIcon(tone);
  return (
    <section aria-labelledby={id} data-status={tone} class={statusClass(tone, extra)}>
      <div data-reveal-skip class="flex min-w-0 items-start gap-4">
        <span class={icon.class}>
          <svg aria-hidden="true" viewBox="0 0 24 24" class="size-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <path d={icon.path} />
          </svg>
        </span>
        <div class="flex min-w-0 flex-col gap-1.5">
          <h2 id={id} class={statusTitle(tone)}>
            {title}
          </h2>
          {text && (
            <p role={live ? (tone === 'danger' ? 'alert' : 'status') : undefined} class="m-0 max-w-reading text-body text-pretty">
              {text}
            </p>
          )}
        </div>
      </div>
      {children && (
        <div data-reveal-skip class="flex flex-none flex-col gap-3 md:items-end">
          {children}
        </div>
      )}
    </section>
  );
}
