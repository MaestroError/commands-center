# Wait tool: delayed continuation in the same task session

Status: implemented and locally verified; uncommitted. Branch: `codex/task-wait-tool`.
Release-runtime verification on Node 26 remains outstanding.
Source: TickTick task 6a483813f48251029e1f04dd, “Wait tool: Prompt self in X minutes”.

## Goal

A specialist can request a one-shot continuation after a delay, end its current
turn, and free its slot for other work. When due, CC delivers a system-origin
message through its existing durable task reply queue into the same session.
No new task, assignment, or execution is created. A timer expiring does not prove
that the external operation has finished; the specialist must check its result.

The primary purpose is waiting for an external dependency: for example, checking
for a support email after six hours or checking Drive access one hour after
requesting it. These are examples, not provider-specific integrations. The agent
uses its existing authorized tools to request access/send a message and later
check the outcome. Waiting grants no additional permission to perform those actions.

## Agent guidance and access controls

Placement: `wait` and `cancel_wait` in the existing `cc_default` group,
alongside self-task and Teams tools, with `task_run` context metadata. These are
embedded CC tools; no new MCP server is needed. Use the existing specialist
Allow / Ask / Deny controls and task/template Allow / Deny overrides. Preserve
the existing autonomous-run rule: inherited Ask is treated as Allow. Deny must
be enforced by the backend, not just by hiding the tool in the UI.

The tool description and task instructions should explain:

- Use wait when progress depends on a future external change and a later check
  can advance the task without another user message.
- Supply minutes and a stable snake_case reason identifier, such as
  `drive_access` or `deployment_finished`. No free-form continuation prompt is
  accepted. Keep the dependency details and references in the existing session.
- Scheduling returns immediately. Finish any independent work, then end the
  turn; CC resumes this same session when due and the specialist is available.
- On continuation, check the external state. Elapsed time is not confirmation
  of success. Do not resend the original email/access request merely because
  the timer fired.
- If still pending, another one-shot wait may be appropriate, up to three
  accepted waits for that reason across the entire task run. Always reuse the
  exact same reason identifier when waiting for the same dependency; never
  rename it to bypass the limit. Escalate when the budget expires
  or when progress requires a decision rather than elapsed time.
- CC already delivers team results automatically; no timer is needed for team
  assignments or CC's internal queues. Cancel an unneeded wait if the dependency
  is resolved early.

Implementation defaults: inherit the existing `cc_default` permission behavior;
task permission snapshots remain authoritative as with other CC tools. An already
authorized timer remains scheduled until explicitly cancelled or its destination
is stopped/archived/deleted. The operator can cancel regardless of tool permission.
This avoids silently changing frozen task permissions when specialist defaults change.

## Existing foundations

- task-reply-queue-service.ts persists replies and atomically claims eligible
  runs while respecting specialist occupancy. It currently has no due timestamp.
- task-execution-service/agent-drain.ts arbitrates queued tasks and replies.
- task-execution-service/reply-flow.ts dispatches to the existing session and
  blocks uncertain delivery after a crash rather than blindly sending again.
- task-service/run-ops.ts keeps a completed owner turn in waiting while team
  assignments remain unresolved. Extend that decision to pending continuations.
- task-scheduler-service.ts has a periodic tick; it currently schedules tasks
  and recurring templates, not continuations of existing sessions.
- Embedded tool callers already resolve trusted task/run ownership. Tools must
  not accept caller-supplied task IDs for the destination.
- Chat and task panel already render the same reply queue and task timeline.

## First version

Task-run context only, including team workers and task sessions opened in chat.
Ordinary standalone chat is deferred: it lacks the durable reply scheduling path.
Register a CC-provided wait tool with the usual specialist/task permission controls.
Input: minutes plus a required short snake*case reason identifier; reject extra
fields, free text, whitespace and slashes. Reason validation:
`^[a-z][a-z0-9]\*(?:*[a-z0-9]+)\*$`, maximum 48 characters.
Limits: 1–1440 minutes and one pending timer per run.
A repeated identical tool-call identity returns its original timer. A new request
while a timer exists returns a conflict naming that timer and asks the agent to cancel before replacing.

## Fixed continuation and retry limit

The agent cannot supply a message body. CC constructs the automatic continuation
from this exact template using validated data:

> Your scheduled {minutes}-minute wait is due. Waiting reason: {reason}. Attempt: {attempt} of 3.

Example:

> Your scheduled 60-minute wait is due. Waiting reason: drive_access. Attempt: 2 of 3.

Do not append instructions or additional details to this message. Usage guidance
belongs in the tool description/task instructions; exhaustion guidance belongs
in the tool error response.

Identify this as a CC automatic continuation in the session and UI, even if the
SDK transport requires a user-role message. It is not a new operator instruction
or authorization. Say the scheduled wait is due rather than asserting exactly
the requested duration elapsed: delivery can occur later when the specialist is busy/offline.
The reason is a label, not instructions. Restricted syntax reduces free-form input
but does not prove that an agent-selected label is semantically harmless.

Enforce the three-wait limit in persistent backend state, atomically with timer
creation. Tool descriptions alone cannot enforce it. The fourth request creates
no timer and returns a structured `wait_limit_reached` error with reason, count,
and fixed guidance to use `mark_needs_human_review` to explain the unresolved
dependency and required help. Returning guidance does not itself change the
task's review state; handle unavailable review-tool permission explicitly.

Confirmed policy: at most three accepted waits per owning run + reason across
the entire run, not merely consecutively. Alternating A/B/A/B does not reset counts.
Each worker run has its own counter. A fresh duplicated task starts fresh.
Accepted schedules consume an attempt; cancellation does not refund it. Replayed
tool calls and rejected requests do not consume attempts. Persist across restarts
and user replies. Resolve replay identity before checking the attempt limit.
Reason aliases cannot be detected reliably from strings; instructions must require
stable reasons. A hard overall run budget is a separate policy, not implied by
this per-reason limit.

The tool persists the request and returns immediately with its due time. It tells
the specialist to end its turn when ready; it does not abort the model mid-tool
call. After the current turn ends, pending work keeps the run waiting rather than
marking it done. Only then is the specialist free for another task.

Timer delivery means no earlier than the due time. Busy specialists and an offline
CC process can delay it. On restart, overdue timers become eligible once, without
new sessions or bypassing normal queue fairness. No promise of exactly-once model
execution across the SDK acceptance boundary: retain the existing recovery and
uncertain-delivery behavior.

Other replies and team results can still resume the session before the timer is
due. Keep the timer until explicitly cancelled; expose its
existence to the specialist on those turns. Finishing the task requires cancelling
unneeded timers. Stop/archive/delete and unavailable destinations must suppress
future delivery; explicitly continuing a stopped run must not revive old timers.

## Implementation checklist

Execution uses the existing reply queue without extracting shared logic. No new
dependency or workspace asset is introduced; the default workspace ignore file
needs no additions. Do not commit without explicit user approval.

1. Persistence/service: extend `db/schema/tasks.ts`, shared followup schema and
   mapper; add `task-wait-service.ts` and `test/services/task-wait-service.test.ts`.
   Verify validation, fixed message, replay, cancellation and whole-run counters.
2. Delivery/lifecycle: extend reply queue, reply flow, scheduler and run status
   paths; verify due-time claims, early replies, restart and worker waiting.
3. Tool/UI: register wait definitions in cc_default; extend existing timeline and
   reply queue with automatic wait labels, due time and cancellation. Verify
   trusted caller, tool catalog permissions and rendered wait state.
4. Acceptance: typecheck, ESLint --fix, focused/full tests, design-system audit,
   then browser acceptance where the local provider setup permits.

- [x] Resolve scope, delay limits, early-message behavior and cancellation UX.
- [x] Register both tools in the existing grouped permission UI/catalog; add
      agent guidance for external dependencies and preserve task Ask semantics.
- [x] Validate reason identifiers; generate fixed automatic messages; persist
      atomic attempt counters and return actionable needs-review guidance on
      exhaustion, enforcing the confirmed whole-run per-reason limit.
- [x] Add a system continuation kind and nullable due timestamp to task followups;
      generate Drizzle migration and shared schemas. Timers are runtime state in
      SQLite, like task runs; workspace-only portability does not include them.
- [x] Filter both queue selection and atomic claim by due time. Use eligibility
      time in arbitration so an old future timer cannot jump older ready work.
      Wake due destinations from the existing scheduler tick and startup recovery.
      Ensure scheduled timers do not block ordinary replies or cause busy loops.
- [x] Add trusted-context schedule/cancel tools with replay deduplication; expose
      waiting work to the completion/status logic, including worker result delivery.
- [x] Extend task stop/archive/delete, auto-archive and reply finalization paths
      for timers. Cancelling the final timer must reconcile status without falsely
      reporting task success or leaving it waiting forever.
- [x] Show reason, scheduled time, ready-but-busy, delivered, cancelled and failed
      states in chat and the task panel; allow the operator to cancel undelivered
      timers. Identify automatic continuations separately from user replies.
      Follow the design system and reuse current timeline/queue components.
- [x] Test time boundaries, ownership/permission denial, replay, cancellation,
      restart/overdue recovery, stopped tasks, earlier user/team messages and queue
      fairness. Preserve uncertain SDK delivery handling.
- [x] Test three accepted waits and fourth rejection, replay at the limit,
      concurrent requests, counter persistence, cancellation accounting, reason
      validation, exact message composition and nonconsecutive per-reason counts.
- [x] Browser acceptance: run A schedules a wait and ends its turn; specialist
      executes B; A becomes due while B is busy; after B completes, A receives the
      continuation in its original session. Also verify a waiting team worker
      does not report a final result to its owner before its continuation finishes.
- [x] Run ESLint --fix, typecheck, relevant tests and design-system audit.

No new dependency, OpenCode upgrade or portable filesystem layout is required.
Review the default workspace ignore policy during implementation; do not modify
existing workspace .gitignore files. Any refactoring needed for reuse requires
confirmation under AGENTS.md before implementation.

## Deferred

Automatic recurring schedules, new background jobs, fixed-time/calendar reminders, standalone
chat timers and time-based permission escalation are outside this first version.
Teams already delivers assignment results automatically; do not add timers merely
to wait for a team worker. Per-reason limits do not establish a global spending
cap when the agent can select different reasons; do not describe them as such.

## Implementation decisions and review

- Reused the durable reply queue in place; no reuse-related extraction was needed.
- Existing task permission snapshots remain authoritative. The new tools inherit
  cc_default policy; changing specialist defaults does not cancel authorized timers.
- Cancelling the final queued continuation of an idle waiting run requests human
  review instead of implying successful completion. An active turn is not aborted.
- The global task default now describes wait rather than creating follow-up tasks.
  Customized workspace prompt files remain untouched; tool descriptions also
  carry the guidance. See `docs/task-waits.md` for operator documentation.
- Independent review found cancellation-order and chat-origin issues. Both were
  reproduced with failing tests and fixed. Chat origin derives from the persisted
  delivery record and baseline, never from matching arbitrary operator text alone.
- The SQLite migration contains only nullable due_at, wait_reason, wait_attempt
  columns on task_run_followups, with generated Drizzle metadata. No workspace
  filesystem migration or default .gitignore change is needed.
- Verification environment: local shell defaults to Node 25; installed SQLite
  binaries target Node 24. Tests use the installed Node 24.21.0 runtime. Node 26
  verification remains necessary on the declared release runtime.

## Verification results

- Backend: 1,881 tests passed (165 files), with two workers.
- Frontend: 1,647 tests passed (157 files), with two workers.
- Shared: 251 tests passed. CLI: 45 tests passed.
- Typecheck, ESLint (including --fix on changed TypeScript), frontend production
  build, design-system audit (27 checks), and git diff --check passed.
- A heavily parallel test/build/browser run hit existing five-second SDK/MCP
  timeouts. The complete backend and frontend suites passed with reduced
  concurrency; no production changes were made to hide those failures.

- Three browser scenarios passed against the embedded SDK: schedule/cancel via
  task UI; task permission denial; a real one-minute wait becomes due while the
  specialist runs another task, then resumes its original session after that task
  finishes. The delivered message also displays its CC origin in chat.
- The worker-does-not-report-early case passed in the backend integration suite.
- Additional simultaneous-scheduling regression passed in the final focused
  wait-service run (37 tests). Final total: 3,825 distinct unit/integration tests.
- No commits, pushes or live workspace configuration edits were made.

## Manual acceptance fixes (December 7)

- [x] Start scheduler/task recovery independently of interactive-chat recovery:
      old missing SDK sessions currently keep the latter retrying forever and
      prevent scheduler startup after HTTP listen. Reproduce with a blocked chat
      recovery in the normal-runtime startup test.
- [x] Show Waiting on the outer task card, prefer the owner run over worker runs,
      and expose the scheduled deadline and Cancel wait directly on that card.
      Reuse existing followup query/cancellation hooks without extracting code.
- [x] Cover the board badge/control and startup recovery with regression tests;
      run lint --fix, typecheck, relevant tests and design-system audit.
- [x] Rebuild the local frontend and restart the development process. Verify the
      reported overdue continuation is delivered; rebuilt board is served for user testing.

Verification: reproduced both failures before the fix. All 12 runtime startup
tests and 129 Tasks page tests pass; ESLint --fix, workspace typecheck,
design-system audit (27 tests), and frontend build pass on local Node 24.
After restarting port 4175, the reported overdue followup was delivered to its
original run and answered with WAIT_RESUMED_OK; the run completed without errors.
The built-in browser requires owner login, so the updated board interaction was
verified by component tests, not a fresh authenticated manual browser pass.

## Waiting notifications and timeline clarity

- [x] Emit an info activity when an owner task turn enters Waiting, using existing
      Open task and Mark read actions. Keep worker waits in their assignment
      timeline. Deduplicate by run/turn; later waiting turns can notify again.
- [x] Identify the static execution-created entry as a CC event and include
      scheduled continuations in the waiting explanation.
- [x] Verify notification mapping, runtime emission, existing activity actions,
      and timeline attribution; lint, typecheck, build and restart local app.
      No portable configuration or filesystem migration is needed; workspace
      .gitignore remains unchanged.

Verification: 117 backend and 37 frontend tests passed, including actual waiting
transition emission and both notification actions. ESLint --fix, workspace
typecheck, design-system audit, and frontend build passed. No commits made.

## PR #219 review fixes

- [x] Hold scheduled waits during human review in queue selection and atomic
      claim; keep explicit operator answers deliverable and preserve review
      status/notifications over Waiting.
- [x] Create enabled Backlog duplicates in both task/template branches and
      verify they can queue without an editor save.
- [x] Run regression suites, lint and typecheck; push fixes and request review.

Review validation: 226 targeted backend tests passed, including review/timer
races, explicit operator answers, notification precedence, and queueing copies
of tasks and templates. Workspace typecheck and targeted ESLint --fix passed.

## PR #219 second review

- [x] Refresh persisted automatic message origins for open task chats when a
      user message arrives or the turn status changes, merging only attribution.
- [x] Prioritize human review over pending timers in task board status.
- [x] Correct the duplicate route test to expect enabled copies.
- [x] Verify regression tests, lint and types; push and request another review.

Validation: 141 frontend and 120 backend tests passed; targeted ESLint and
workspace typecheck passed. An unrelated pending-interaction timing test failed
once in the concurrent frontend run and passed on the full focused rerun.

## PR #219 cancellation and board review

- [x] Make completion's pending-work decision and run write one SQLite transaction
      shared with cancellation serialization; test cancellation between completion
      entry and its write.
- [x] Keep the Review badge ahead of waiting workers; test owner review with an
      active waiting assignment.
- [x] Run focused suites, lint/typecheck, commit each fix and resolve review threads.

Validation: cancellation interleaving regression failed before the fix;
212 backend tests and 132 Tasks page tests passed. Final wait suite (46 tests),
ESLint --fix, workspace typecheck and design-system audit also passed.

## PR #219 finalization/cancellation race

- [x] Reproduce timer cancellation after a reply turn enters Waiting but before
      its sending reply is marked answered.
- [x] With reuse-refactor approval, extract the existing atomic waiting-run/task
      reconciliation and invoke it when cancellation or finalization removes work.
- [x] Verify remaining continuations/assignments are preserved and run tests/lint.

Validation: the interleaving regression failed before the fix. All 216 focused
backend tests pass, including preservation of pending timers, replies and assignments.
Targeted ESLint --fix and workspace typecheck passed.

## PR #219 task propagation and finalization notifications

- [x] Reproduce cancellation between the run write and task-status propagation;
      use fresh state in an atomic propagation transaction.
- [x] Reproduce suppressed review notification after reply reconciliation;
      permit that transition while preserving the turn identity guard.
- [x] Run focused tests, ESLint and typecheck.

Validation: both regressions fail before their fixes. All 218 focused backend
tests pass, including the action-required activity and terminal callback after
reconciliation. ESLint --fix and workspace typecheck passed.
