# Development

## Tooling

- **Bun** is the package manager, script runner, and unit test runner.
- **Vite** is the development server and production bundler.
- **Node.js 26.x** runs the Playwright scenarios. `.nvmrc` selects it for version
  managers, and `package.json` pins `engines.node` so Vercel deploys with Node.js 26.
- **Biome** lints TypeScript, JSON, and CSS, and formats TypeScript and JSON.

```bash
bun install
bunx playwright install chromium   # once, for the browser suite
bun run dev
```

To make `git blame` skip the one-time formatting commit:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

## Checks

```bash
bun run lint            # Biome lint and format check
bun run format          # Apply Biome formatting and safe fixes
bun run typecheck       # Application and test TypeScript
bun run test:unit       # Board logic and DOM-free UI state, no browser required
bun run test:coverage   # Unit tests with the coverage threshold from bunfig.toml
bun run test:config     # Node, Bun and Vercel settings agree across files
bun run test:browser    # Every browser scenario; requires Node.js 26 and Playwright Chromium
bun run test:scenario fact-picker writing-review   # Named scenarios only
bun run test:smoke      # Build, then smoke and accessibility checks against dist/
bun test                # Unit, config and browser suites
bun run build           # Production bundle in dist/
```

GitHub Actions runs lint, typecheck, unit tests with coverage, config tests,
and the build on every push to `main` and every pull request. The browser suite
runs as a separate job that uploads `output/` when it fails, and a third job
runs the production smoke and accessibility checks against a fresh build.

## Verification layers

| Layer | Where | What it guards |
| --- | --- | --- |
| Unit and functional | `src/**/*.test.ts` | Board commands, review, projections, exports, drafts |
| Property-based | `src/board/board-properties.test.ts` | Rules that hold for any edit sequence: valid ids and references, lossless save and reopen, undo/redo against a history model, inert Mermaid labels |
| Fuzz | `src/board/board-file-fuzz.test.ts` | Opening arbitrary, damaged or hand-written files and stored drafts never throws, and anything accepted renders and saves |
| Compatibility | `src/board/saved-board-compat.test.ts` | Frozen boards in `src/board/fixtures/` still open and save losslessly, with exports pinned by snapshot |
| Coverage | `bunfig.toml` | Every module the unit tests load keeps at least 95% of lines and 90% of functions covered |
| Config | `tests/config/` | `.nvmrc`, `engines`, CI and `vercel.json` agree |
| Acceptance | `tests/browser/` | Author workflows in Chromium against the development server |
| Production smoke | `tests/browser/production-smoke.ts` | The deployed bundle loads its chunks and fonts, makes no off-origin requests, downloads and restores a board |
| Accessibility | `tests/browser/accessibility.ts` | axe-core WCAG 2.2 A/AA checks on each main view, desktop and phone |

Property and fuzz tests use [fast-check](https://fast-check.dev). A failure
prints the smallest command sequence or file it found and a `seed`; pass
`{ seed, path }` as the last argument to `fc.assert` to replay it. Generators
live in `src/board/test-support/`. Never edit the compatibility fixtures: they
stand in for files authors already have. When an export changes on purpose,
review the snapshot diff and run `bun test --update-snapshots`.

## Project layout

```text
src/
  app.ts                # Browser entry point
  board/                # Board model, session, file contract, preview and review
    *.test.ts           # Unit tests beside the modules they exercise
    fixtures/           # Frozen saved boards for compatibility tests
    test-support/       # Property and fuzz test generators
  ui/                   # Browser rendering, event handling and styles
    *.test.ts           # Unit tests for DOM-free UI state
tests/
  browser/              # Chromium scenarios sharing one app server and browser
  config/               # Toolchain and deploy settings agree across files
public/                 # Static assets copied by Vite
docs/
  prd/                  # Product requirements
  issues/               # Implementation specifications and verification notes
```

Start with `src/board/argument-board.ts` for board data and commands,
`src/board/argument-board-session.ts` for workflow state and undo/redo,
`src/ui/workspace-controller.ts` for DOM-free UI workflow orchestration, or
`src/ui/argument-board-browser.ts` for the browser DOM adapter. UI commands are
registered by `data-action` name in `src/ui/workspace-controller.ts`; buttons,
keyboard shortcuts, and unit tests dispatch through the same interface. Product
terminology lives in [GLOSSARY.md](../GLOSSARY.md).

`src/board/local-draft.ts` owns draft restoration, save timing, conflict choices,
saved-board tracking, and whether to suggest turning saving on. Both
`session.importFile` and `localDraft.loadOther` accept synchronous or
asynchronous replacement confirmation so validation and conflict checks happen
before prompting the author. Recovery tests use memory storage and a controlled
clock through the same interface.

`src/board/fact-library.ts` owns the rules for Gather Facts and Fact
Attachments: search and filters, incomplete-fact guidance, Evidence-backed
attachment requirements, which facts a destination can attach and why, fact
usage, and what deleting a fact affects. `src/board/review.ts` emits typed
`ReviewIssue.target` values for Structural checks, and
`src/board/construction-guidance.ts` suggests the next construction step and
tracks whether the author has started. All three are unit-tested without a
browser.

`src/ui/gathered-fact-editing.ts` owns fact-field rendering and editing, shared
editor updates, lazy editor/picker hydration, attachment-picker interactions,
fact/attachment DOM ID resolution, search/filter state, and filtered-card
reconciliation. It keeps the active editor intact and refreshes completeness
across Fact Attachments. One function decides how a fact's completeness shows,
for the full render and for partial refreshes alike.

`src/ui/writing-review-gate.ts` owns the optional Reasoning review in front of
Writing exports: which panel replaces the stage, which export is waiting, and
whether exports carry the Draft label. `src/ui/writing-view.ts` and
`src/ui/reasoning-review.ts` own pure HTML rendering for Writing exports, print,
compact outlines, Structural checks, Reasoning notes, and the Review stage. All
three have no DOM dependencies and are unit-tested.

`src/ui/editing-position.ts` owns DOM-surface preservation for a mounted app:
open disclosure state, unchanged-HTML region patching, menu and outline-dialog
lifecycle, and editing-position (focus, selection, and scroll) restoration
across renders and stage excursions.

`src/ui/app-dialog.ts` provides the in-page confirmation and shortcut dialogs
used instead of `window.confirm` and `window.alert`. A dialog settles in the same
task as the author's choice, so the outcome is applied before it is seen to close.
`src/ui/workspace-controller.ts` owns copy feedback, file errors, and Undo
offers; an Undo offer expires as soon as the board changes again.

`src/board/argument-preview-projection.ts` is the one projection of a board for
reading: the Mermaid diagram, evidence groups, and the writing document with
numbered sources used by the readable outline, print, Reasoning review, and
Writing exports. `src/board/writing-export.ts` only formats that document.

`src/ui/argument-preview.ts` owns preview markup, mode, diagram caching, pending
renders, failure recovery, zoom, and resize handling. After replacing the app
markup, the browser calls `sync()` even when Preview is inactive, invalidating
older insertion targets. Rendering stays lazy, with one cached source per app.

## Browser scenarios

Chromium's pipe hangs under Bun on Windows, so the Bun browser test runs every
scenario in one Node process and reports each as its own test. The runner starts
one Vite server on a free port and one Chromium, runs every scenario in
`tests/browser/scenarios.ts` against them, and closes both after success,
failure, or timeout. A scenario that exceeds `ARGUMENT_SCENARIO_TIMEOUT`
(default 180000 ms) fails and the rest still run.

Add a scenario by exporting `(browser, appUrl) => Promise<void>` and registering
it in `tests/browser/scenarios.ts`. Scenarios in `buildScenarios` run only with
`--build`, which serves `dist/` through `vite preview` instead of the
development server. Answer the app's confirmation dialogs with
`answerAppDialog` from `tests/browser/app-dialog.ts`.

Temporary smoke-test files use `output/browser-smoke/` and are removed after the
run. Browser review artifacts live in `output/playwright/`; generated output is
ignored by Git.
