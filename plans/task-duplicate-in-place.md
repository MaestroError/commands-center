# Duplicate tasks in place

- [x] Reuse the existing duplicate endpoint/mutation for board, completed-task
      panel actions, and full task detail. Preserve the original task and history;
      create a new Backlog task with " Copy" appended, without editor navigation.
- [x] Route the panel's completed-task action through the board's existing
      duplicate handler. Keep Back to Backlog for unexecuted tasks.
- [x] Reuse the Alert primitive for a small dismissible status notification:
      "Added new task to backlog". Retain the current page/panel.
- [x] Update regression tests for in-place duplication, completed-task actions,
      and backend Backlog/title behavior. Run lint --fix, tests, typecheck,
      design audit and build; restart local development app.
      No new dependency, portable configuration, migration, or .gitignore update.

Verified: 131 Tasks page tests, 62 backend service tests, and 11 route tests
passed. ESLint --fix, typecheck, design-system audit, and frontend build passed.
The local development server was rebuilt/restarted. No commits made.
