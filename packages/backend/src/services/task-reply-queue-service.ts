import { createTaskRunFollowupInputSchema, type TaskRun } from "@cc/shared/schemas";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import { agents, task_run_followups, task_runs, task_subtasks, tasks } from "../db/schema/index.js";
import { BadRequestError, ConflictError, NotFoundError } from "../lib/api-error.js";
import { mapTaskRun, mapTaskRunFollowup } from "./task-service/mappers.js";
import { getTaskStatusAfterTerminalRun } from "./task-service/status.js";

export function createTaskReplyQueueService(db: AppDb) {
  const service = {
    next(agentId: string, at = new Date()) {
      return db
        .select({ reply: task_run_followups, run: task_runs })
        .from(task_run_followups)
        .innerJoin(task_runs, eq(task_runs.id, task_run_followups.run_id))
        .where(
          and(
            eq(task_runs.agent_id, agentId),
            eq(task_run_followups.status, "queued"),
            sql`(${task_run_followups.kind} != 'scheduled_wait' or (${task_runs.needs_human_review} = 0 and coalesce(${task_runs.outcome}, '') != 'needs_human_review'))`,
            sql`(${task_run_followups.due_at} is null or ${task_run_followups.due_at} <= ${at.getTime()})`,
            inArray(task_runs.status, ["completed", "failed", "error", "waiting"]),
            sql`not exists (select 1 from task_run_followups active_reply where active_reply.run_id = ${task_runs.id} and active_reply.status in ('delivering', 'sending', 'blocked'))`,
          ),
        )
        .orderBy(
          sql`max(${task_run_followups.created_at}, coalesce(${task_run_followups.due_at}, 0), coalesce(${task_runs.completed_at}, 0))`,
          task_run_followups.id,
        )
        .get();
    },
    pendingAgents() {
      return db
        .selectDistinct({ agentId: task_runs.agent_id })
        .from(task_run_followups)
        .innerJoin(task_runs, eq(task_runs.id, task_run_followups.run_id))
        .where(inArray(task_run_followups.status, ["queued", "delivering", "sending"]))
        .all();
    },
    get(id: string) {
      return db.select().from(task_run_followups).where(eq(task_run_followups.id, id)).get();
    },
    assertTarget(run: TaskRun) {
      const task = db.select().from(tasks).where(eq(tasks.id, run.taskId)).get();
      const agent = db.select().from(agents).where(eq(agents.id, run.agentId)).get();
      if (!task || task.deleted_at) throw new NotFoundError("Task not found.");
      if (task.archived) throw new BadRequestError("Archived tasks cannot receive replies.");
      if (agent?.status !== "active") throw new BadRequestError("Specialist is unavailable.");
      if (["cancelled", "skipped"].includes(run.status))
        throw new BadRequestError("Cancelled or skipped runs cannot receive replies.");
    },
    claim(id: string, run: TaskRun, baseline: number, at = new Date()) {
      return db.transaction((tx) => {
        const current = tx.select().from(task_runs).where(eq(task_runs.id, run.id)).get();
        const reply = tx
          .select()
          .from(task_run_followups)
          .where(eq(task_run_followups.id, id))
          .get();
        if (
          !current ||
          !reply ||
          reply.status !== "queued" ||
          reply.run_id !== run.id ||
          (reply.kind === "scheduled_wait" &&
            (current.needs_human_review || current.outcome === "needs_human_review")) ||
          (reply.due_at !== null && reply.due_at > at) ||
          !["completed", "failed", "error", "waiting"].includes(current.status)
        )
          return false;
        if (
          tx
            .select()
            .from(task_runs)
            .where(and(eq(task_runs.agent_id, run.agentId), eq(task_runs.status, "running")))
            .get()
        )
          return false;
        if (
          tx
            .select()
            .from(task_run_followups)
            .where(
              and(
                eq(task_run_followups.run_id, run.id),
                inArray(task_run_followups.status, ["delivering", "sending", "blocked"]),
              ),
            )
            .get()
        )
          return false;
        const task = tx.select().from(tasks).where(eq(tasks.id, run.taskId)).get();
        const agent = tx.select().from(agents).where(eq(agents.id, run.agentId)).get();
        if (!task || task.deleted_at || task.archived || agent?.status !== "active")
          throw new BadRequestError("Reply destination became unavailable.");
        const timestamp = new Date();
        const metadata: Record<string, unknown> = { ...run.triggerMetadata, replyId: id };
        delete metadata["opencodeMonitor"];
        tx.update(task_runs)
          .set({
            status: "running",
            outcome: null,
            needs_human_review: false,
            human_review_reason: null,
            review_question_json: null,
            error_message: null,
            error_details_json: null,
            completed_at: null,
            cancelled_at: null,
            cancellation_reason: null,
            result_text: null,
            final_message: null,
            started_at: timestamp,
            updated_at: timestamp,
            trigger_metadata_json: JSON.stringify(metadata),
          })
          .where(eq(task_runs.id, run.id))
          .run();
        tx.update(task_run_followups)
          .set({
            status: "delivering",
            baseline_message_count: baseline,
            delivery_started_at: timestamp,
            updated_at: timestamp,
            error_message: null,
          })
          .where(eq(task_run_followups.id, id))
          .run();
        if (!current.subtask_id)
          tx.update(tasks)
            .set({ status: "queued", updated_at: timestamp })
            .where(and(eq(tasks.id, run.taskId), isNull(tasks.deleted_at)))
            .run();
        return true;
      });
    },
    accept(id: string) {
      db.update(task_run_followups)
        .set({ status: "sending", delivered_at: new Date(), updated_at: new Date() })
        .where(and(eq(task_run_followups.id, id), eq(task_run_followups.status, "delivering")))
        .run();
    },
    block(id: string, reason: string) {
      db.update(task_run_followups)
        .set({ status: "blocked", error_message: reason, updated_at: new Date() })
        .where(
          and(
            eq(task_run_followups.id, id),
            inArray(task_run_followups.status, ["queued", "delivering"]),
          ),
        )
        .run();
    },
    cancel(id: string, runId: string): ReturnType<typeof mapTaskRunFollowup> {
      const reply = service.get(id);
      if (!reply || reply.run_id !== runId) throw new NotFoundError("Reply not found.");
      return service.cancelForTask(id, reply.task_id);
    },
    cancelForTask(id: string, taskId: string): ReturnType<typeof mapTaskRunFollowup> {
      return db.transaction((tx) => {
        const reply = tx
          .update(task_run_followups)
          .set({ status: "cancelled", updated_at: new Date() })
          .where(
            and(
              eq(task_run_followups.id, id),
              eq(task_run_followups.task_id, taskId),
              or(
                eq(task_run_followups.status, "queued"),
                and(
                  eq(task_run_followups.status, "blocked"),
                  isNull(task_run_followups.delivery_started_at),
                ),
              ),
              inArray(task_run_followups.kind, [
                "operator_reply",
                "review_answer",
                "scheduled_wait",
              ]),
            ),
          )
          .returning()
          .get();
        if (!reply) throw new ConflictError("Only undelivered replies can be cancelled.");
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
        return mapTaskRunFollowup(reply);
      });
    },
    cancelWaitsForTask(taskId: string) {
      const rows = db
        .select()
        .from(task_run_followups)
        .where(
          and(
            eq(task_run_followups.task_id, taskId),
            eq(task_run_followups.kind, "scheduled_wait"),
            inArray(task_run_followups.status, ["queued", "blocked"]),
            isNull(task_run_followups.delivery_started_at),
          ),
        )
        .all();
      for (const row of rows) service.cancelForTask(row.id, taskId);
    },
    cancelPending(runId: string) {
      db.update(task_run_followups)
        .set({ status: "cancelled", updated_at: new Date() })
        .where(
          and(
            eq(task_run_followups.run_id, runId),
            inArray(task_run_followups.status, ["queued", "blocked"]),
          ),
        )
        .run();
    },
    payload(id: string) {
      const reply = db.select().from(task_run_followups).where(eq(task_run_followups.id, id)).get();
      if (!reply) throw new NotFoundError("Reply not found.");
      return createTaskRunFollowupInputSchema.parse({
        body: reply.body,
        ...(reply.payload_json ? (JSON.parse(reply.payload_json) as Record<string, unknown>) : {}),
      });
    },
  };
  return service;
}
