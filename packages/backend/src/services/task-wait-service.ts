import { and, count, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "../db/client.js";
import { createId } from "../db/ids.js";
import { agents, task_run_followups, task_runs, tasks } from "../db/schema/index.js";
import { BadRequestError, ConflictError } from "../lib/api-error.js";
import { mapTaskRunFollowup } from "./task-service/mappers.js";

export const taskWaitInputSchema = z.strictObject({
  minutes: z.number().int().min(1).max(1440),
  reason: z
    .string()
    .max(48)
    .regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/),
});

export function createTaskWaitService(db: AppDb) {
  return {
    schedule(runId: string, input: unknown, requestId: string, at = new Date()) {
      const parsed = taskWaitInputSchema.parse(input);
      return db.transaction((tx) => {
        const run = tx.select().from(task_runs).where(eq(task_runs.id, runId)).get();
        if (!run || run.status !== "running")
          throw new BadRequestError("Wait requires an active task run.");
        const task = tx.select().from(tasks).where(eq(tasks.id, run.task_id)).get();
        const agent = tx.select().from(agents).where(eq(agents.id, run.agent_id)).get();
        if (!task || task.deleted_at || task.archived || agent?.status !== "active")
          throw new BadRequestError("Wait destination is unavailable.");
        const replay = tx
          .select()
          .from(task_run_followups)
          .where(
            and(
              eq(task_run_followups.run_id, runId),
              eq(task_run_followups.request_id, `wait:${requestId}`),
            ),
          )
          .get();
        if (replay) return mapTaskRunFollowup(replay);
        const pending = tx
          .select()
          .from(task_run_followups)
          .where(
            and(
              eq(task_run_followups.run_id, runId),
              eq(task_run_followups.kind, "scheduled_wait"),
              inArray(task_run_followups.status, ["queued", "blocked"]),
            ),
          )
          .get();
        if (pending)
          throw new ConflictError(
            `A pending wait already exists (${pending.id}). Cancel it before scheduling another.`,
          );
        const attempts = tx
          .select({ count: count() })
          .from(task_run_followups)
          .where(
            and(
              eq(task_run_followups.run_id, runId),
              eq(task_run_followups.kind, "scheduled_wait"),
              eq(task_run_followups.wait_reason, parsed.reason),
            ),
          )
          .get()!.count;
        if (attempts >= 3)
          throw new BadRequestError(
            `wait_limit_reached: You have already scheduled three waits for ${parsed.reason}. Use mark_needs_human_review to explain the unresolved dependency and required help. If that tool is unavailable, report the blocker to the operator in your final response. Do not rename the reason to bypass the limit.`,
          );
        const attempt = attempts + 1;
        const row = tx
          .insert(task_run_followups)
          .values({
            id: createId(),
            task_id: run.task_id,
            run_id: runId,
            kind: "scheduled_wait",
            status: "queued",
            request_id: `wait:${requestId}`,
            body: `Your scheduled ${parsed.minutes}-minute wait is due. Waiting reason: ${parsed.reason}. Attempt: ${attempt} of 3.`,
            due_at: new Date(at.getTime() + parsed.minutes * 60_000),
            wait_reason: parsed.reason,
            wait_attempt: attempt,
            created_at: at,
            updated_at: at,
          })
          .returning()
          .get();
        return mapTaskRunFollowup(row);
      });
    },
  };
}
