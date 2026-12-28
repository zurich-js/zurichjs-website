/**
 * The site as Netlify runs it, with a fake Sane behind it: builds against that Sane, then serves the
 * static files and the real server function. The function runs without SANE_API_URL, SANE_WEB_URL and
 * SANE_ORGANIZATION, as on Netlify, where netlify.toml's variables only exist while building: the
 * suite only passes when the build carried them into the bundle.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { serveDist } from '../../tools/serve-dist.mjs';
import { fakeSane, KEY, ORG } from '../fixtures/fake-sane.ts';
import { NOW, SANE_PORT, SEEDS, SITE_PORT } from './seeds.ts';

const web = fileURLToPath(new URL('../../apps/web/', import.meta.url));
/** Not `dist`, which the other suite checks and this build must not replace. */
const out = '.netlify/tickets-dist';
const sane = `http://127.0.0.1:${SANE_PORT}`;

await fakeSane(SEEDS).serve(SANE_PORT);

const { SANE_API_URL: _api, SANE_WEB_URL: _web, SANE_ORGANIZATION: _org, ...env } = process.env;
const build = spawn('pnpm', ['build', '--outDir', out], {
  cwd: web,
  stdio: 'inherit',
  env: { ...env, CONTENT_SOURCE: 'sample', BUILD_NOW: NOW, SANE_API_URL: sane, SANE_WEB_URL: sane, SANE_ORGANIZATION: ORG },
});
const [code] = await once(build, 'exit');
if (code !== 0) process.exit(1);

// The function's clock starts at the suite's moment and runs on from there.
const ahead = Date.parse(NOW) - Date.now();
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args: [] | [number]) {
    super(...((args.length ? args : [RealDate.now() + ahead]) as [number]));
  }
  static override now = () => RealDate.now() + ahead;
} as DateConstructor;

for (const name of ['SANE_API_URL', 'SANE_WEB_URL', 'SANE_ORGANIZATION']) delete process.env[name];
process.env.SANE_API_KEY = KEY;

const { createHandler } = (await import(pathToFileURL(`${web}.netlify/build/entry.mjs`).href)) as {
  createHandler: (options: { notFoundContent?: string }) => (request: Request, context: object) => Promise<Response>;
};
const handler = createHandler({});
serveDist(SITE_PORT, `${web}${out}/`, (request) => handler(request, { ip: '127.0.0.1', cookies: {}, geo: {}, params: {} }));
