/**
 * Class recipes shared by .astro components and their Preact twins, so each look is defined once.
 * Every size comes from a theme token (theme.css): no pixels here.
 */
export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

export const isExternal = (href: string) => /^(https?:|mailto:)/.test(href);
/** Links to other sites open in a new tab; mail links do not. */
export const opensNewTab = (href: string | undefined) => !!href && isExternal(href) && !href.startsWith('mailto:');

/* ------------------------------------------------------------------------------------------------ Motion */

/**
 * Motion recipes (the rules are in motion.css, the durations in theme.css). Hover and colour changes use
 * `transition-colors`, whose default duration is the feedback token.
 *   enter  fades in when it appears: notices, field errors, state swaps in islands.
 *   drop   a dropdown shown and hidden with the `hidden` attribute: fades and drops 4px in, leaves faster.
 *   fade   a native <dialog> (and its backdrop) fades in and out.
 *   sheet  a native <dialog> fades and rises in, and sinks out (Modal).
 *   load   an image that fades in once loaded (reveal.ts marks it while it loads).
 */
export const motion = {
  enter: 'motion-enter',
  drop: 'motion-drop',
  fade: 'motion-fade',
  sheet: 'motion-sheet',
  load: 'motion-load',
} as const;

/* ------------------------------------------------------------------------------------------------ Buttons */

/**
 * Four variants, one height (48px, like form fields; owner, 12th November 2026).
 *   primary    black; on hover the colours flip to white with the black border kept.
 *   secondary  grey with a subtle border; on hover it turns black.
 *   cta        yellow, for the one thing a page asks for; hover #E3CB16.
 *   plain      no fill or border, grey on hover: interface controls (sort, filter, close), never content actions.
 * `inverse` is for black surfaces, where the same roles are mirrored: primary is white and flips to black,
 * secondary is dark grey and turns white.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'cta' | 'plain';

const buttonBase =
  'inline-flex items-center justify-center gap-2 box-border border rounded-pill font-bold text-center no-underline cursor-pointer select-none transition-colors min-h-control min-w-control disabled:cursor-not-allowed';
const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'bg-black text-white border-black hover:bg-white hover:text-black',
  secondary: 'bg-grey text-black border-grey-frame hover:bg-black hover:text-white hover:border-black',
  cta: 'bg-yellow text-black border-yellow hover:bg-yellow-hover hover:border-yellow-hover',
  plain: 'bg-transparent text-black border-transparent hover:bg-grey',
};
const buttonInverse: Record<ButtonVariant, string> = {
  primary: 'bg-white text-black border-white hover:bg-black hover:text-white',
  secondary: 'bg-ink-2 text-white border-ink-3 hover:bg-white hover:text-black hover:border-white',
  cta: buttonVariants.cta,
  plain: 'bg-transparent text-white border-transparent hover:bg-ink-2',
};
const buttonDisabled = 'disabled:bg-grey disabled:border-grey disabled:text-grey-text';

export interface ButtonLook {
  variant?: ButtonVariant;
  inverse?: boolean;
  /** No text, only an icon: a round button (give it a label). */
  iconOnly?: boolean;
  /** Full width on phones, its own width from 800px. */
  grow?: boolean;
}
export const buttonClass = ({ variant = 'primary', inverse = false, iconOnly = false, grow = false }: ButtonLook = {}, extra?: string) =>
  cx(
    buttonBase,
    (inverse ? buttonInverse : buttonVariants)[variant],
    variant !== 'plain' && buttonDisabled,
    iconOnly ? 'p-0' : cx(variant === 'plain' ? 'px-4' : 'px-6', 'text-body leading-normal'),
    // Full width only on phones: from 480px buttons keep their own width and sit side by side (owner, 12th November 2026).
    grow && 'max-phone:grow max-phone:basis-full',
    extra,
  );

/** A link with words and a round arrow (ArrowLink): the arrow is the round icon button, and answers to the whole link. */
export const arrowLink = {
  link: 'group/arrow inline-flex w-fit items-center gap-3 rounded-pill text-body font-bold whitespace-nowrap text-black no-underline',
  disc: buttonClass({ variant: 'secondary', iconOnly: true }, 'flex-none group-hover/arrow:bg-black group-hover/arrow:text-white group-hover/arrow:border-black'),
};

/** The words that open a Disclosure: 44px, with the chevron after them. */
export const disclosureSummaryClass = 'flex min-h-chip w-fit cursor-pointer list-none items-center gap-2 rounded-tag text-compact font-bold text-black';

/** Items of a list with a line between them, where each item has parts of its own and space alone does not say where one ends (owner, 1st December 2026). */
export const dividedListClass = 'm-0 flex list-none flex-col divide-y divide-grey-frame p-0 *:py-8 *:first:pt-0 *:last:pb-0';

/* ------------------------------------------------------------------------------------------------ Tags */

/** A label you read, never press: 6px corners, not a pill (owner, 12th November 2026). */
export type TagSize = 'sm' | 'md';
/**
 * Pick the tone that contrasts with the parent: grey on white, white on grey, black for times and status.
 * success and danger label a state (a paid membership, a failed payment): green only for success, red only for errors.
 */
export type TagTone = 'grey' | 'white' | 'black' | 'success' | 'danger';
const tagSizes: Record<TagSize, string> = {
  sm: 'min-h-tag-sm px-2.5 py-0.5 text-meta',
  md: 'min-h-tag-md px-3.5 py-1 text-compact',
};
const tagTones: Record<TagTone, string> = {
  grey: 'bg-grey text-black',
  white: 'bg-white text-black',
  black: 'bg-black text-white font-bold',
  success: 'bg-success-soft text-success font-bold',
  danger: 'bg-danger-soft text-danger font-bold',
};
export const tagClass = (size: TagSize = 'sm', tone: TagTone = 'grey', extra?: string) =>
  cx('inline-flex items-center max-w-full rounded-tag leading-tight', tagSizes[size], tagTones[tone], extra);
/** A tag that is a link: the same tag plus a hover, and an invisible layer that makes the hit area 44px tall. */
export const tagLinkClass = (size: TagSize = 'sm', extra?: string) =>
  cx(
    tagClass(size, 'grey'),
    'relative no-underline hover:bg-grey-hover transition-colors after:absolute after:inset-x-0',
    size === 'sm' ? 'after:-inset-y-2.5' : 'after:-inset-y-1.5',
    extra,
  );
/** A filter that is a control: 44px, bold, outlined; black when selected. */
export const chipClass = (selected = false, extra?: string) =>
  cx(
    'inline-flex items-center gap-2 min-h-chip px-4 rounded-pill border no-underline font-bold text-compact transition-colors cursor-pointer',
    selected ? 'bg-black border-black text-white' : 'bg-white border-grey-line text-black hover:border-black',
    extra,
  );

/* ------------------------------------------------------------------------------------------------ Cards */

/**
 * One card, chosen by surface (Card.astro adds behaviour: link, disclosure, action).
 *   outline  white with a frame: lists of items on white. The frame is functional, not decoration.
 *   filled   soft grey: the card itself is the block (workshops, contact options).
 *   plain    no box, same padding, so its text lines up with cards around it.
 *   white    white without a frame, on black or grey.
 *   inverse  dark, on black.
 */
export type CardSurface = 'outline' | 'filled' | 'plain' | 'white' | 'inverse';
export type CardPadding = 'sm' | 'md' | 'lg';
export const cardSurfaces: Record<CardSurface, string> = {
  outline: 'bg-white text-black border border-grey-frame',
  filled: 'bg-grey-soft text-black',
  plain: 'text-black',
  white: 'bg-white text-black',
  inverse: 'bg-ink text-white on-black',
};
export const cardPadding: Record<CardPadding, string> = {
  sm: 'p-card-sm gap-2',
  md: 'p-card-md gap-3',
  lg: 'p-card-lg gap-5',
};
/** A static card for Preact islands (Card.astro is the full component): 24px corners, text touching the edge. */
export const cardClass = (surface: CardSurface = 'outline', padding: CardPadding = 'md', extra?: string) =>
  cx('flex flex-col min-w-0 rounded-card', cardSurfaces[surface], cardPadding[padding], extra);

/** A whole card that is one choice (membership tier, sponsorship package): 3px frame, yellow when chosen. */
export const choiceCardClass = (extra?: string) =>
  cx(
    'group relative flex flex-col gap-3 rounded-card bg-white border-3 border-grey-frame cursor-pointer transition-colors p-card-lg',
    'hover:border-grey-mid has-checked:border-yellow',
    'has-focus-visible:outline-3 has-focus-visible:outline-yellow has-focus-visible:outline-offset-2',
    extra,
  );
/** The dot of a choice card: on the title's first line, filled yellow with a tick when chosen. */
export const choiceDotClass =
  'size-7 rounded-full border-2 border-grey-line bg-white flex items-center justify-center text-transparent group-has-checked:bg-yellow group-has-checked:border-yellow group-has-checked:text-black';

/** Feedback and important notes. Green only for success, red only for errors. */
export type NoticeTone = 'note' | 'success' | 'danger';
const noticeTones: Record<NoticeTone, string> = {
  note: 'bg-white border border-grey-frame',
  success: 'bg-success-soft',
  danger: 'bg-danger-soft',
};
/** A notice fades in when it appears (a form's result, a state change), so it is noticed without a jump. */
export const noticeClass = (tone: NoticeTone = 'note', extra?: string) => cx('flex gap-4 rounded-card text-black p-card-md', noticeTones[tone], motion.enter, extra);

/**
 * The state of an account and the one thing to do, at the top of its page (StatusBanner). Each tone has its own
 * icon, so the colour never says it alone. Green for "in order" is for account status only (owner, 30th November 2026).
 *   danger   something failed and needs the reader.
 *   action   the next step is theirs: black, with the page's one yellow button.
 *   waiting  we are doing something; nothing for them to do.
 *   good     in order.
 *   neutral  no state yet, or an ended one.
 */
export type StatusTone = 'danger' | 'action' | 'waiting' | 'good' | 'neutral';
const statusTones: Record<StatusTone, { box: string; title: string; icon: string; path: string; button: ButtonLook }> = {
  danger: { box: 'bg-danger-soft text-black', title: 'text-danger', icon: 'bg-danger text-white', path: 'M12 6v7.5M12 18v.01', button: { variant: 'primary' } },
  action: { box: 'on-black bg-black text-white', title: 'text-white', icon: 'bg-white text-black', path: 'M5 12h14M13 6l6 6-6 6', button: { variant: 'cta' } },
  waiting: { box: 'bg-grey-soft text-black', title: 'text-black', icon: 'bg-ink-3 text-white', path: 'M12 6v6l4 2.5', button: { variant: 'primary' } },
  good: { box: 'bg-success-soft text-black', title: 'text-success', icon: 'bg-success text-white', path: 'M5.5 12.5l4.5 4.5L18.5 7.5', button: { variant: 'secondary' } },
  neutral: { box: 'bg-grey-soft text-black', title: 'text-black', icon: 'bg-ink-3 text-white', path: 'M12 11v7M12 6v.01', button: { variant: 'primary' } },
};
export const statusClass = (tone: StatusTone, extra?: string) =>
  cx('flex flex-col gap-5 rounded-card p-card-lg md:flex-row md:items-center md:justify-between md:gap-8', statusTones[tone].box, extra);
export const statusTitle = (tone: StatusTone) => cx('m-0 text-subsection font-bold text-balance outline-hidden', statusTones[tone].title);
export const statusIcon = (tone: StatusTone) => ({
  class: cx('flex size-11 flex-none items-center justify-center rounded-full', statusTones[tone].icon),
  path: statusTones[tone].path,
});
/** The look of the one button of a status. */
export const statusButton = (tone: StatusTone): ButtonLook => statusTones[tone].button;

/** A link in the contents of a long page (Contents): 44px, filled when it is the section being read. */
export const contentsLinkClass = (current: boolean) =>
  cx(
    'flex min-h-chip items-center justify-between gap-3 rounded-field px-4 py-2 text-compact text-black no-underline transition-colors',
    current ? 'bg-grey font-bold' : 'hover:bg-grey-soft',
  );

/* ------------------------------------------------------------------------------------------------ Type */

export type HeadingSize = 'display' | 'title' | 'section' | 'subsection' | 'card';
export const headingClass: Record<HeadingSize, string> = {
  display: 'text-display',
  title: 'text-title',
  section: 'text-section',
  subsection: 'text-subsection',
  card: 'text-card-title',
};
export type TextSize = 'lead' | 'body' | 'compact' | 'meta';
export const textClass: Record<TextSize, string> = {
  lead: 'text-lead',
  body: 'text-body',
  compact: 'text-compact',
  meta: 'text-meta',
};
export type TextTone = 'default' | 'muted' | 'inverse' | 'inverse-muted';
export const textTone: Record<TextTone, string> = {
  default: 'text-black',
  muted: 'text-ink-2',
  inverse: 'text-white',
  'inverse-muted': 'text-grey-light',
};

/* ------------------------------------------------------------------------------------------------ Others */

export type MonogramTone = 'grey' | 'white' | 'blue';
export type MonogramSize = 'avatar' | 'tile' | 'portrait';
const monoTones: Record<MonogramTone, string> = { grey: 'bg-grey', white: 'bg-white', blue: 'bg-blue-soft' };
const monoSizes: Record<MonogramSize, string> = {
  avatar: 'rounded-full items-center justify-center text-meta',
  tile: 'aspect-square w-full rounded-card items-center justify-center text-title',
  portrait: 'aspect-square w-full rounded-card items-end p-card-sm text-title',
};
export const monogramClass = (tone: MonogramTone = 'grey', size: MonogramSize = 'tile', extra?: string) =>
  cx('flex font-bold text-black box-border', monoTones[tone], monoSizes[size], extra);

/**
 * A choice in a form (radio or checkbox): a light bordered option with the native control visible and regular
 * weight, so it never looks like a button (Bogdan's review, 4th November 2026). 48px, like every field.
 */
export const optionClass = (invalid = false, extra?: string) =>
  cx(
    'inline-flex items-center gap-2.5 min-h-control px-3.5 py-2 rounded-field border-3 bg-white text-compact text-black cursor-pointer select-none transition-colors',
    'hover:border-grey-mid has-checked:border-yellow has-disabled:opacity-50 has-disabled:cursor-not-allowed',
    'has-focus-visible:outline-3 has-focus-visible:outline-yellow has-focus-visible:outline-offset-2',
    invalid ? 'border-danger' : 'border-grey-frame',
    extra,
  );
/** The native radio or checkbox inside an option. Its option draws the focus ring, so it draws none of its own. */
export const optionInput = 'size-4.5 m-0 flex-none accent-black cursor-pointer focus-visible:outline-none';
