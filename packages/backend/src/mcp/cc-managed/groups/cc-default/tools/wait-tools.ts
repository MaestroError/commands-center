import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "../../../../../db/client.js";
import { task_run_followups } from "../../../../../db/schema/index.js";
import {
  createTaskWaitService,
  taskWaitInputSchema,
} from "../../../../../services/task-wait-service.js";
import { createTaskReplyQueueService } from "../../../../../services/task-reply-queue-service.js";
import type { CcManagedToolDefinition } from "../../../server-registry.js";

export const waitToolMetadata = [
  {
    name: "wait",
    description:
      "Schedule a continuation of this task session after 1–1440 minutes while waiting for an external dependency (for example, a support reply or file access). Returns immediately; finish independent work and end your turn to free the specialist. Always reuse the exact same snake_case reason identifier for the same dependency. At most three waits per reason across the entire run; never rename a reason to bypass this limit. CC sends a fixed automatic message when due and the specialist is available. On resumption check the dependency using existing context; elapsed time does not prove success. Do not repeat the original email/access request merely because time passed. CC already delivers Teams results automatically; no wait is needed for Teams or internal CC queues. Cancel unneeded waits before finishing the task. If the limit is reached, use mark_needs_human_review to explain the blocker and required help.",
    context: "task_run" as const,
  },
  {
    name: "cancel_wait",
    description:
      "Cancel this task run's pending scheduled wait when it is no longer needed. Cancellation does not refund its attempt. Does not cancel team results or operator replies.",
    context: "task_run" as const,
  },
];

export function createWaitToolDefinitions(db: AppDb): CcManagedToolDefinition[] {
  const waits = createTaskWaitService(db);
  const queue = createTaskReplyQueueService(db);
  return waitToolMetadata.map((tool) => ({
    ...tool,
    inputSchema: tool.name === "wait" ? taskWaitInputSchema : z.strictObject({}),
    execute(input, context) {
      if (context.caller?.context !== "task_run")
        throw new Error("Wait tools require a trusted task caller.");
      const runId = context.caller.taskRunId;
      if (tool.name === "cancel_wait") {
        z.strictObject({}).parse(input);
        const pending = db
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
        const result = pending ? queue.cancel(pending.id, runId) : { status: "no_pending_wait" };
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      }
      if (!context.messageID || !context.callID)
        throw new Error("Wait requires a stable tool-call identity.");
      try {
        const result = waits.schedule(runId, input, `${context.messageID}:${context.callID}`);
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith("wait_limit_reached:"))
          throw error;
        const result = {
          code: "wait_limit_reached",
          reason: taskWaitInputSchema.parse(input).reason,
          attempts: 3,
          message: error.message,
        };
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        };
      }
    },
  }));
}
