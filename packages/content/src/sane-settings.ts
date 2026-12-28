/** Where Sane is, and which organisation there is the site's own (docs/domains/events/overview.md). None is a secret. */
export interface SaneSettings {
  /** Where Sane's API answers. */
  apiUrl: string;
  /** Where Sane's own pages are. */
  webUrl: string;
  /** The site's own organisation on Sane: its link name. Without it no ticket is taken on this site. */
  organization?: string;
}

const trimSlash = (url: string) => url.replace(/\/+$/, '');

/** Read from the environment of a build. A Netlify function does not have it: apps/web bakes the result in (astro.config.mjs). */
export const saneConfig = (env: Record<string, string | undefined>): SaneSettings => ({
  apiUrl: trimSlash(env.SANE_API_URL || 'https://api.sane.events'),
  webUrl: trimSlash(env.SANE_WEB_URL || 'https://sane.events'),
  ...(env.SANE_ORGANIZATION?.trim() ? { organization: env.SANE_ORGANIZATION.trim() } : {}),
});
