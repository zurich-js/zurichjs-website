/** What a function cannot read from its environment at run time, because Netlify only sets it while building (astro.config.mjs writes it into the bundle). */
declare const __PREVIEW_ORIGIN__: string | undefined;

/** The address of this deploy preview or branch deploy. Undefined on production, and outside a build. */
export const PREVIEW_ORIGIN = typeof __PREVIEW_ORIGIN__ === 'undefined' ? undefined : __PREVIEW_ORIGIN__;
