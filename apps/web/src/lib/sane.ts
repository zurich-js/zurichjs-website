/**
 * Where Sane is and which organisation there is this site's own. Set while building (SANE_API_URL,
 * SANE_WEB_URL, SANE_ORGANIZATION) and written into the bundle by astro.config.mjs, because Netlify's
 * functions do not get the variables of netlify.toml. Nothing here is a secret: those are read where
 * they are used, at run time (server/sane.ts).
 */
import { saneConfig, type SaneSettings } from '@zurichjs/content/sane-settings';

declare const __SANE_SETTINGS__: SaneSettings | undefined;

/** Outside a build (Vitest) the constant does not exist, and the environment is read instead. */
export const SANE: SaneSettings = typeof __SANE_SETTINGS__ === 'undefined' ? saneConfig(process.env) : __SANE_SETTINGS__;
