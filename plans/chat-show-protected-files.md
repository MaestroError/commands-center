# Show protected files in chat

The chat workspace tree already receives isCritical metadata but filters these
entries out. Add an off-by-default Show protected switch with a shield icon.
It affects visibility only; existing server protections and row action guards
remain intact. Use the existing Switch primitive and semantic theme tokens.

Keep fetched nodes intact and filter only the rendered tree, including cached
directory children. This avoids extra requests or stale visibility responses
when toggling. The setting is local to the mounted file panel, not portable
workspace configuration. No filesystem or default .gitignore changes are needed.

- [x] Add the switch and render-time filtering for roots and nested entries.
- [x] Verify default hiding, toggle behavior, nested files and protected actions.
- [x] Run focused frontend tests, ESLint --fix, typecheck and design-system audit.

Validation: 34 focused workspace file-panel tests passed, including drag/drop
regressions. ESLint --fix, workspace typecheck and design-system audit passed.

## UI feedback

- [x] Replace the labeled switch with a shield / crossed-out shield icon toggle.
- [x] Keep row spacers fixed-width so long filenames cannot shift file alignment.
- [x] Add protected-entry shield indicators matching File Manager.
- [x] Update tests, run lint/types/design audit, and rebuild the local preview.

UI feedback validation: 34 focused tests, ESLint, frontend typecheck,
design-system audit and preview build passed. Browser preview requires login,
so final visual verification remains for the signed-in session.

## Pre-PR regression review

- [x] Cover refresh while toggling visibility and protected directory expansion.
- [x] Add browser layout coverage for long and protected filename alignment.
- [x] Run tests, lint, types and design audit before committing and pushing.

Pre-PR validation: 36 focused component/drag-drop tests and the Chromium
layout regression passed. The browser test measures filename alignment and
checks protection badges, disabled deletion, and visibility toggling.
ESLint --fix, workspace typecheck and design-system audit passed.

## PR review: protected directory drops

- [x] Reproduce external uploads and internal moves bubbling to the root.
- [x] Consume protected-directory drag-enter, drag-over and drop events.
- [x] Run regression tests, lint and type checks; push and resolve the thread.

Review validation: upload and move regressions both failed before the guard.
All 38 focused tests, ESLint --fix and workspace typecheck pass.
