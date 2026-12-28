---
type: System
title: CI and GitHub workflows
description: The GitHub Actions workflows, what each CI job checks, and the dependency audit policy.
tags: [operations, ci, github-actions]
timestamp: '2026-12-28T00:00:00Z'
---

# CI and GitHub workflows

| Workflow                                      | Runs on                                                 | What it does                                                                     |
| --------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `CI` (`.github/workflows/ci.yml`)             | every PR, and pushes to `main`                          | The jobs below, in parallel.                                                     |
| `Dependency Review` (`dependency-review.yml`) | every PR                                                | Blocks known-vulnerable dependencies.                                            |
| `Deploy Studio` (`deploy-studio.yml`)         | changes under `apps/studio` reaching `main`, or by hand | `sanity deploy --yes` with `SANITY_DEPLOY_TOKEN` ([Studio](/systems/studio.md)). |
| `preview-db-cleanup.yml`                      | a PR closing                                            | Drops that PR's Neon database `pr_<number>` (`NEON_PREVIEW_DATABASE_URL`).       |

## CI jobs

- **checks** (Lint, types, unit tests, audit): `pnpm lint` (oxlint), `pnpm lint:ui` (the design-system ESLint rules), `pnpm format:check` (oxfmt), `pnpm knip`, `pnpm typecheck` (`astro check` and `tsc`), `pnpm test` (Vitest), `pnpm audit --audit-level moderate`.
- **studio** (Studio build and generated types): the Studio's ESLint, `sanity build`, and a check that `packages/content/src/sanity.types.ts` and `apps/studio/schema.json` match what `pnpm --filter @zurichjs/studio typegen` generates.
- **e2e** (Build, e2e, visual), once per Playwright project (`mobile` at 390 px, `desktop` at 1440 px), side by side:
  - the build, with sample content and a fixed clock
  - Playwright end-to-end, accessibility and visual regression for that project, with 4 workers (one per vCPU; the default 2 left the runner half idle), every spec with reduced motion, and `e2e/motion.spec.ts` with motion on ([Testing](/systems/testing.md))
  - a "Visual diff summary" step that shows where each screenshot differs
- **tickets** (Tickets on Sane): `pnpm e2e:tickets`, which builds the site against a fake Sane and runs the real server function ([Testing](/systems/testing.md))
- **site** (Build, SEO parity, Lighthouse on main):
  - the same build
  - the SEO and LLM parity gate ([SEO](/systems/seo.md))
  - Lighthouse on mobile (`lighthouserc.json`), only on pushes to `main` and in runs started by hand, never on a pull request (owner, 25th November 2026): performance ≥ 0.9 as the median of 3 runs, accessibility and SEO = 1, best practices ≥ 0.95. Shared runners vary in speed; local runs score 99–100.

- **CI ok**: runs after the others and fails unless every one of them succeeded (a failed, cancelled or skipped job counts as a failure). It is the required status check on `main`, with `dependency-review`, so a pull request cannot merge while a check is failing or still running, and renaming a job does not change what is required.

A new push to a pull request cancels its older run. On `main` every push has a run of its own, so a later merge never cancels the run of the one before it.

The jobs run in parallel and each builds the site itself, so a pull request's run takes as long as its slowest job, the e2e suite (about 3 minutes), instead of the 8 the single site job took. A Lighthouse failure therefore shows on `main` after the merge, not before it. To try a change to the Lighthouse step before it merges, start CI by hand on its branch: `gh workflow run ci.yml --ref <branch>`. Reports are uploaded for 14 days as `reports-e2e-mobile`, `reports-e2e-desktop` and `reports-site`. CI runs on `ubuntu-latest` with Playwright's own Chromium headless shell, the same build the visual baselines were made with. `.github/actions/playwright-chromium` installs it. The system packages it needs (nine font packages) come from the Actions cache, keyed on the runner image and the Playwright version, because the Ubuntu mirror has stalled that install for up to 15 minutes; a new image or Playwright version installs them from apt once and saves a new entry.

**Measuring a CI change:** `node tools/ci/metrics.mjs --split <sha>` compares the runs without and with commit `<sha>` (wall time, each job and the slowest steps, as p50 and p95), for pull requests by default or `--event push` for `main`. Add `--flaky` to count tests that passed only on retry, which the run still reports as a success. Compare at least 10 runs on each side. Measured with it: #118 took successful pull request runs from p50 450 s to 197 s.

**No CI job calls an AI model** (owner). There is no AI review workflow; CodeRabbit and the CI checks review PRs.

## Dependency audit

- The repository root's `minimumReleaseAge` delays new releases as a supply-chain policy.
- **No advisory is ignored.** The picomatch ignore (`GHSA-fc5q-39xc-vjpf`, owner, 18th November 2026) was removed on 19th November 2026, when the audit passed without it. If an advisory with no fixed release blocks a deploy again, an ignore goes in `auditConfig.ignoreGhsas` in `pnpm-workspace.yaml` with a reason and the owner's go-ahead.
- **`@emnapi/runtime` is overridden to 1.x** in `pnpm-workspace.yaml`. Since Astro 7.4.12 pnpm otherwise fills the `@napi-rs/wasm-runtime` peer with the 2.0.0 beta, which breaks `astro check`.
- Other overrides patch transitive packages within their major version; each has a comment in `pnpm-workspace.yaml`.

## Related concepts

- [Testing](/systems/testing.md), [SEO](/systems/seo.md), [Local development](/systems/local-development.md), [Troubleshooting](/systems/operations/troubleshooting.md)

# Related specs

None.
