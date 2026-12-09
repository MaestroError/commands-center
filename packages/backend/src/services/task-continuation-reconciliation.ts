import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import { task_run_followups, task_runs, task_subtasks, tasks } from "../db/schema/index.js";
import { mapTaskRun } from "./task-service/mappers.js";
import { getTaskStatusAfterTerminalRun } from "./task-service/status.js";

type Transaction = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

export function reconcileTaskContinuations(
  tx: Transaction,
  reply: { run_id: string | null; task_id: string },
): void {
  if (reply.run_id) {
    const remaining = tx
      .select()
      .from(task_run_followups)
      .where(
        and(
          eq(task_run_followups.run_id, reply.run_id),
          inArray(task_run_followups.status, ["queued", "delivering", "sending", "blocked"]),
        ),
      )
      .get();
    const assignment = tx
      .select()
      .from(task_subtasks)
      .where(
        and(
          eq(task_subtasks.owner_run_id, reply.run_id),
          isNull(task_subtasks.accepted_at),
          isNull(task_subtasks.deleted_at),
        ),
      )
      .get();
    if (!remaining && !assignment) {
      const reason = "Pending continuation cancelled. Review the task before continuing.";
      tx.update(task_runs)
        .set({
          status: "error",
          needs_human_review: true,
          outcome: "needs_human_review",
          human_review_reason: reason,
          error_message: reason,
          updated_at: new Date(),
          completed_at: new Date(),
        })
        .where(and(eq(task_runs.id, reply.run_id), eq(task_runs.status, "waiting")))
        .run();
    }
  }
  const pending = tx
    .select()
    .from(task_run_followups)
    .where(
      and(
        eq(task_run_followups.task_id, reply.task_id),
        inArray(task_run_followups.status, ["queued", "delivering", "sending", "blocked"]),
      ),
    )
    .get();
  const active = tx
    .select()
    .from(task_runs)
    .where(
      and(
        eq(task_runs.task_id, reply.task_id),
        inArray(task_runs.status, ["queued", "running", "waiting"]),
      ),
    )
    .get();
  if (!pending && !active) {
    const root = tx
      .select()
      .from(task_runs)
      .where(and(eq(task_runs.task_id, reply.task_id), isNull(task_runs.subtask_id)))
      .orderBy(desc(task_runs.created_at), desc(task_runs.id))
      .get();
    const status = root ? getTaskStatusAfterTerminalRun(mapTaskRun(root)) : undefined;
    if (status)
      tx.update(tasks)
        .set({ status, updated_at: new Date() })
        .where(and(eq(tasks.id, reply.task_id), eq(tasks.status, "queued")))
        .run();
  }
}
