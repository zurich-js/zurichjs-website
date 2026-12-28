// @ts-check
import netlify from '@astrojs/netlify';
import preact from '@astrojs/preact';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, fontProviders } from 'astro/config';
import { saneConfig } from '@zurichjs/content/sane-settings';
import { font } from '@zurichjs/design/font';

import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LEGACY_REDIRECTS } from './src/lib/redirects.mjs';

/**
 * Content-driven redirects (old speaker IDs, events by their link name on Sane) are rendered to /content-redirects.txt
 * by a page, then appended to Netlify's _redirects here and the file removed.
 * Runs after the adapter has written _redirects (integrations run in order).
 */
/** @returns {import('astro').AstroIntegration} */
const contentRedirects = () => ({
  name: 'zurichjs:content-redirects',
  hooks: {
    'astro:build:done': ({ dir }) => {
      const src = fileURLToPath(new URL('content-redirects.txt', dir));
      if (!existsSync(src)) return;
      const lines = readFileSync(src, 'utf8');
      if (lines.trim()) appendFileSync(fileURLToPath(new URL('_redirects', dir)), `\n# Content: old speaker IDs, and events by their link name on Sane\n${lines}`);
      rmSync(src);
    },
  },
});

// Static-first: every page is prerendered. Only API routes opt out (`export const prerender = false`)
// and run as Netlify Functions.
export default defineConfig({
  site: 'https://zurichjs.com',
  output: 'static',
  // No edge functions here, and their dev emulation needs Deno.
  adapter: netlify({ devFeatures: { images: true, environmentVariables: false, edgeFunctions: false } }),
  trailingSlash: 'never',
  // Inline CSS: removes the render-blocking stylesheet request (one Tailwind sheet, small).
  build: { format: 'file', inlineStylesheets: 'always' },
  integrations: [preact({ compat: true }), contentRedirects()],
  vite: {
    plugins: [tailwindcss()],
    // The variables of netlify.toml, and a preview's own address, exist while building and not in a function:
    // the server bundle carries them (src/lib/sane.ts, src/server/auth.ts).
    define: {
      __SANE_SETTINGS__: JSON.stringify(saneConfig(process.env)),
      __PREVIEW_ORIGIN__: JSON.stringify((process.env.CONTEXT && process.env.CONTEXT !== 'production' && process.env.DEPLOY_PRIME_URL) || undefined) ?? 'undefined',
    },
  },
  // Figtree (variable, 300–900) self-hosted from the design package through the Astro Fonts API:
  // generates @font-face, a metric-matched fallback and the preload link (<Font> in BaseLayout).
  fonts: [
    {
      provider: fontProviders.local(),
      name: font.family,
      cssVariable: font.cssVariable,
      fallbacks: [...font.fallbacks],
      options: { variants: [{ src: [`@zurichjs/design/fonts/${font.file}`], weight: font.weights, style: 'normal', display: 'swap' }] },
    },
  ],
  redirects: LEGACY_REDIRECTS,
  prefetch: { prefetchAll: false, defaultStrategy: 'hover' },
  devToolbar: { enabled: false },
});
