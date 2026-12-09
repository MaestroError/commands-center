# Scheduled task waits

A specialist can use `cc_default_wait` when a task depends on an external change,
such as a support reply, file access, or a deployment. It schedules a continuation
in the same session and returns immediately. After the specialist ends its turn,
the run stays **Waiting** and the specialist can work on other tasks.

```json
{ "minutes": 60, "reason": "drive_access" }
```

Minutes must be an integer from 1 to 1440. Reasons are snake_case identifiers of
at most 48 characters. The agent must reuse the same identifier for the same
dependency. There is no free-form message input. CC sends exactly:

> Your scheduled 60-minute wait is due. Waiting reason: drive_access. Attempt: 1 of 3.

The scheduler checks periodically; the time is a minimum delay. A busy specialist
or an offline CC process can postpone delivery. On restart, overdue waits become
eligible for the normal reply queue. The event does not prove the dependency is
ready and grants no additional permissions.

Each run may schedule at most three waits for each reason across its entire
lifetime. The fourth request returns `wait_limit_reached` with instructions to
call `mark_needs_human_review`. Cancelling does not refund an attempt; retrying
the same tool call does not consume another attempt. Changing reasons does not
reset existing counters. This is a per-reason limit, not a global token budget.

## Permissions and cancellation

`wait` and `cancel_wait` appear in the existing `cc_default` tool group. Specialist
permissions offer Allow / Ask / Deny; task and template overrides offer Allow /
Deny. As for other autonomous tools, inherited Ask is approved automatically.
Task permission snapshots determine access; changes to specialist defaults do
not revoke an already-authorized timer. The tools are available in task runs,
including workers and task sessions opened in chat, but not standalone chats.

Only one undelivered wait can exist per run. The specialist can cancel it with
`cancel_wait` (no arguments). The operator can use **Cancel wait** in the task
timeline or chat's pending-message panel, regardless of tool permissions. If the
last pending work of an idle run is cancelled, the run requires human review;
cancelling a timer does not assert that its dependency succeeded.

Early user replies and team results can resume the session while a timer remains
scheduled. Cancel the timer when it is no longer needed. Stopping, archiving or
deleting the task cancels undelivered waits. Continuing/restoring the task does
not revive them. Timers and attempt history are runtime state in SQLite, like
runs; copying only portable workspace configuration does not reconstruct them.

Teams results already resume the owner automatically. Workers with pending waits
do not report a final result to their owner until their work finishes.

The shipped global task prompt includes wait guidance. Customized
`configuration/system-prompts/global-task.md` overrides are preserved; update
older custom instructions that recommend creating another task merely to wait.

Scheduled waits remain queued while a run needs human review. They cannot clear
the review request automatically; an explicit operator reply or review answer
can resume the run. The review notification takes priority over Waiting.
