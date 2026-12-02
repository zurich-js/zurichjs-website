import type { ComponentChildren } from 'preact';
import { arrowLink, opensNewTab } from '../recipes.ts';

/** A link with its words and a round arrow, 48px: the way out of an item in a list (a meetup's page). One link, so one target and one name. */
export function ArrowLink({ href, children }: { href: string; children: ComponentChildren }) {
  return (
    <a href={href} class={arrowLink.link} {...(opensNewTab(href) ? { target: '_blank', rel: 'noopener' } : {})}>
      <span>{children}</span>
      <span aria-hidden="true" class={arrowLink.disc}>
        <svg viewBox="0 0 24 24" class="size-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M7 17L17 7M8 7h9v9" />
        </svg>
      </span>
    </a>
  );
}
