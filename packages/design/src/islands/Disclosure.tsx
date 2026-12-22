import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { cx, disclosureSummaryClass } from '../recipes.ts';

/**
 * Text that opens more text under it: a native <details> (the keyboard, find in page and the focus are the
 * browser's) with the chevron of a disclosure card. For a whole card that opens, use Card's `disclosure`.
 */
export function Disclosure({ label, children, class: extra }: { label: ComponentChildren; children: ComponentChildren; /** Layout only. */ class?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details class={cx('motion-disclosure', extra)} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary class={disclosureSummaryClass}>
        <span>{label}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          class={cx('size-5 flex-none transition-transform duration-reveal ease-glide', open && 'rotate-180')}
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </summary>
      {children}
    </details>
  );
}
