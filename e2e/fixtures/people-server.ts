/**
 * Bundles people-handlers.ts with esbuild, as apps/web/scripts/bundle-functions.mjs does for Netlify:
 * Playwright's own loader cannot read theme.css, which the emails import as text.
 */
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '../..');
const esbuild = createRequire(join(root, 'apps/web/package.json'))('esbuild') as { build(options: object): Promise<unknown> };

export async function peopleHandlers(): Promise<typeof import('./people-handlers.ts')> {
  const outfile = join(mkdtempSync(join(tmpdir(), 'zjs-people-')), 'handlers.mjs');
  await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'people-handlers.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    banner: { js: "import { createRequire as __zjsCreateRequire } from 'node:module'; const require = __zjsCreateRequire(import.meta.url);" },
    // The certificate's fonts and wordmark: nothing here draws a certificate.
    loader: { '.ttf': 'empty', '.png': 'empty' },
    logLevel: 'error',
  });
  return (await import(pathToFileURL(outfile).href)) as typeof import('./people-handlers.ts');
}
