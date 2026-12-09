// createTaskRunOps: task-service methods split out of the god-file (issue #99).

import {
  addTaskRunArtifactInputSchema,
  type CreateTaskRunInput,
  createTaskRunInputSchema,
  markTaskRunNeedsReviewInputSchema,
  reviewQuestionSchema,
  setTaskRunResultInputSchema,
  type TaskRun,
  type TaskRunArtifact,
  type TaskRunStatus,
  type UpdateTaskRunInput,
  updateTaskRunInputSchema,
} from "@cc/shared/schemas";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { createId, now } from "../../db/ids.js";
import { task_run_followups, task_runs, task_subtasks, tasks } from "../../db/schema/index.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../lib/api-error.js";
import type { TaskServiceRef } from "../task-service.js";
import type { TaskServiceContext } from "./context.js";
import { type QueueTaskOptions, queueTaskOptionsSchema } from "./context.js";
import {
  isRunningAgentConstraintError,
  mapTaskRunWithReplyState,
  normalizeFallbackModels,
  parseFallbackModels,
  stringifyOptional,
} from "./mappers.js";

export function createTaskRunOps(ctx: TaskServiceContext, service: TaskServiceRef) {
  const {
    applyTaskStatusForTerminalRun,
    artifactService,
    options,
    requireActiveAgent,
    requireTask,
    requireWritableRun,
  } = ctx;
  return {
    async tryStartQueuedRun(
      id: string,
      input: Omit<UpdateTaskRunInput, "status"> = {},
    ): Promise<TaskRun | undefined> {
      const existing = await options.db.query.task_runs.findFirst({
        where: (table, operators) => operators.eq(table.id, id),
      });

      if (!existing || existing.status !== "queued") {
        return undefined;
      }

      const running = await service.getRunningRunForAgent(existing.agent_id);

      if (running) {
        return undefined;
      }

      try {
        const [row] = await options.db
          .update(task_runs)
          .set({
            status: "running",
            started_at: input.startedAt ? new Date(input.startedAt) : existing.started_at,
            updated_at: now(),
          })
          .where(and(eq(task_runs.id, id), eq(task_runs.status, "queued")))
          .returning();

        return row ? mapTaskRunWithReplyState(options.db, options.config, row) : undefined;
      } catch (error) {
        if (isRunningAgentConstraintError(error)) {
          return undefined;
        }

        throw error;
      }
    },

    async queueTask(input: QueueTaskOptions): Promise<TaskRun> {
      const parsed = queueTaskOptionsSchema.parse(input);
      const task = await requireTask(parsed.taskId, { includeArchived: true });

      if (task.archived) {
        throw new BadRequestError("Archived tasks cannot be queued.");
      }

      if (!task.enabled || task.status === "disabled" || task.status === "draft") {
        throw new BadRequestError("Task must be enabled before it can be queued.");
      }

      const activeRun = await service.getActiveRunForTask(task.id, parsed.subtaskId);

      if (activeRun) {
        throw new ConflictError("Task already has an active run.", { runId: activeRun.id });
      }

      const subtask = parsed.subtaskId
        ? await options.db.query.task_subtasks.findFirst({
            where: (table, operators) =>
              operators.and(
                operators.eq(table.id, parsed.subtaskId ?? ""),
                operators.eq(table.task_id, task.id),
                operators.isNull(table.deleted_at),
              ),
          })
        : undefined;

      if (parsed.subtaskId && !subtask) {
        throw new NotFoundError("Task subtask not found.");
      }

      const run = await service.createRun({
        id: parsed.id,
        taskId: task.id,
        subtaskId: parsed.subtaskId,
        agentId: parsed.agentId ?? subtask?.agent_id ?? task.default_agent_id ?? task.agent_id,
        model: parsed.model ?? task.model ?? undefined,
        fallbackModels: normalizeFallbackModels(
          parsed.fallbackModels ?? parseFallbackModels(task.fallback_models),
          parsed.model ?? task.model ?? undefined,
        ),
        retryOfRunId: parsed.retryOfRunId,
        status: "queued",
        triggerSource: parsed.triggerSource,
        context: parsed.context,
        triggerMetadata: parsed.metadata,
        renderedPrompt: parsed.renderedPrompt ?? "",
        renderedContext: parsed.renderedContext,
        effectivePermissions: parsed.effectivePermissions,
      });
      const timestamp = now();

      await options.db
        .update(tasks)
        .set({
          status: "queued",
          latest_run_id: run.subtaskId ? task.latest_run_id : run.id,
          updated_at: timestamp,
        })
        .where(and(eq(tasks.id, task.id), isNull(tasks.deleted_at)));

      return run;
    },

    async createRun(input: CreateTaskRunInput): Promise<TaskRun> {
      const parsed = createTaskRunInputSchema.parse(input);
      await requireTask(parsed.taskId, {
        includeArchived: true,
        includeTemplateProxy: true,
      });

      await requireActiveAgent(parsed.agentId);

      const timestamp = now();
      const row = options.db.transaction((tx) => {
        const existing = tx
          .select()
          .from(task_runs)
          .where(
            and(
              eq(task_runs.task_id, parsed.taskId),
              parsed.subtaskId
                ? eq(task_runs.subtask_id, parsed.subtaskId)
                : isNull(task_runs.subtask_id),
            ),
          )
          .get();
        if (existing)
          throw new ConflictError(
            "This task or assignment already has an execution. Reply to continue it, or duplicate the task for a fresh attempt.",
            { runId: existing.id },
          );
        if (parsed.subtaskId) {
          const assignment = tx
            .select()
            .from(task_subtasks)
            .where(
              and(
                eq(task_subtasks.id, parsed.subtaskId),
                eq(task_subtasks.task_id, parsed.taskId),
                isNull(task_subtasks.deleted_at),
              ),
            )
            .get();
          if (!assignment?.owner_run_id)
            throw new BadRequestError("Only owner-delegated team assignments can run.");
        }
        const inserted = tx
          .insert(task_runs)
          .values({
            id: parsed.id ?? createId(),
            task_id: parsed.taskId,
            subtask_id: parsed.subtaskId ?? null,
            agent_id: parsed.agentId,
            model: parsed.model ?? null,
            fallback_models: JSON.stringify(
              normalizeFallbackModels(parsed.fallbackModels, parsed.model ?? undefined),
            ),
            retry_of_run_id: parsed.retryOfRunId ?? null,
            opencode_session_id: parsed.opencodeSessionId ?? null,
            status: parsed.status,
            trigger_source: parsed.triggerSource,
            outcome: parsed.outcome ?? null,
            context_json: stringifyOptional(parsed.context),
            trigger_metadata_json: stringifyOptional(parsed.triggerMetadata),
            rendered_prompt: parsed.renderedPrompt,
            rendered_context_json: stringifyOptional(parsed.renderedContext),
            effective_permissions_json: stringifyOptional(parsed.effectivePermissions),
            final_message: parsed.finalMessage ?? null,
            result_text: parsed.resultText ?? null,
            needs_human_review: parsed.needsHumanReview,
            human_review_reason: parsed.humanReviewReason ?? null,
            result_json: stringifyOptional(parsed.result),
            error_message: parsed.errorMessage ?? null,
            error_details_json: stringifyOptional(parsed.errorDetails),
            started_at: parsed.startedAt ? new Date(parsed.startedAt) : null,
            completed_at: parsed.completedAt ? new Date(parsed.completedAt) : null,
            cancelled_at: parsed.cancelledAt ? new Date(parsed.cancelledAt) : null,
            cancellation_reason: parsed.cancellationReason ?? null,
            created_at: timestamp,
            updated_at: timestamp,
          })
          .returning()
          .get();
        if (!parsed.subtaskId) {
          tx.update(task_run_followups)
            .set({ run_id: inserted.id })
            .where(
              and(eq(task_run_followups.task_id, parsed.taskId), isNull(task_run_followups.run_id)),
            )
            .run();
          tx.update(tasks)
            .set({ latest_run_id: inserted.id })
            .where(eq(tasks.id, parsed.taskId))
            .run();
        }
        return inserted;
      });

      return mapTaskRunWithReplyState(options.db, options.config, row);
    },

    async updateRun(id: string, input: UpdateTaskRunInput): Promise<TaskRun | undefined> {
      const parsed = updateTaskRunInputSchema.parse(input);
      const row = options.db.transaction((tx) => {
        const existing = tx.select().from(task_runs).where(eq(task_runs.id, id)).get();

        if (!existing) {
          return undefined;
        }

        if (parsed.subtaskId && parsed.subtaskId !== existing.subtask_id)
          throw new ConflictError("An execution cannot be moved to another assignment.");
        if (
          parsed.opencodeSessionId &&
          existing.opencode_session_id &&
          parsed.opencodeSessionId !== existing.opencode_session_id
        )
          throw new ConflictError(
            "An execution cannot switch sessions. Duplicate the task for a fresh attempt.",
          );

        let mergedStatus = parsed.status ?? existing.status;
        const needsReview =
          (parsed.needsHumanReview ?? existing.needs_human_review) ||
          (parsed.outcome ?? existing.outcome) === "needs_human_review";
        if (parsed.status === "completed" && !needsReview) {
          const outstanding = tx
            .select()
            .from(task_subtasks)
            .where(
              and(
                eq(task_subtasks.owner_run_id, id),
                isNull(task_subtasks.accepted_at),
                isNull(task_subtasks.deleted_at),
              ),
            )
            .get();
          const pendingWait = tx
            .select()
            .from(task_run_followups)
            .where(
              and(
                eq(task_run_followups.run_id, id),
                eq(task_run_followups.kind, "scheduled_wait"),
                inArray(task_run_followups.status, ["queued", "blocked"]),
              ),
            )
            .get();
          if (outstanding || pendingWait) mergedStatus = "waiting";
        }
        // Freeze the run's outcome comment the first time it goes terminal with
        // content, so later reactivation (e.g. answering a reply) can keep
        // rewriting final_message/result_text without retroactively changing
        // what the Feedback timeline already showed as this run's comment.
        const isTerminalStatus = !["queued", "running"].includes(mergedStatus);
        const mergedOutcomeText =
          parsed.resultText ??
          existing.result_text ??
          parsed.finalMessage ??
          existing.final_message ??
          parsed.errorMessage ??
          existing.error_message;
        const shouldFreezeOutcome =
          isTerminalStatus && Boolean(mergedOutcomeText) && !existing.initial_outcome_text;

        const updated = tx
          .update(task_runs)
          .set({
            opencode_session_id: parsed.opencodeSessionId ?? existing.opencode_session_id,
            subtask_id: parsed.subtaskId ?? existing.subtask_id,
            fallback_models:
              parsed.fallbackModels === undefined
                ? existing.fallback_models
                : JSON.stringify(normalizeFallbackModels(parsed.fallbackModels)),
            retry_of_run_id: parsed.retryOfRunId ?? existing.retry_of_run_id,
            status: mergedStatus,
            outcome: parsed.outcome ?? existing.outcome,
            context_json:
              parsed.context === undefined
                ? existing.context_json
                : stringifyOptional(parsed.context),
            trigger_metadata_json:
              parsed.triggerMetadata === undefined
                ? existing.trigger_metadata_json
                : stringifyOptional(parsed.triggerMetadata),
            rendered_prompt: parsed.renderedPrompt ?? existing.rendered_prompt,
            rendered_context_json:
              parsed.renderedContext === undefined
                ? existing.rendered_context_json
                : stringifyOptional(parsed.renderedContext),
            effective_permissions_json:
              parsed.effectivePermissions === undefined
                ? existing.effective_permissions_json
                : stringifyOptional(parsed.effectivePermissions),
            final_message: parsed.finalMessage ?? existing.final_message,
            result_text: parsed.resultText ?? existing.result_text,
            initial_outcome_text: shouldFreezeOutcome
              ? mergedOutcomeText
              : existing.initial_outcome_text,
            initial_outcome_at: shouldFreezeOutcome
              ? parsed.completedAt
                ? new Date(parsed.completedAt)
                : (existing.completed_at ?? now())
              : existing.initial_outcome_at,
            needs_human_review: parsed.needsHumanReview ?? existing.needs_human_review,
            human_review_reason: parsed.humanReviewReason ?? existing.human_review_reason,
            result_json:
              parsed.result === undefined ? existing.result_json : stringifyOptional(parsed.result),
            error_message: parsed.errorMessage ?? existing.error_message,
            error_details_json:
              parsed.errorDetails === undefined
                ? existing.error_details_json
                : stringifyOptional(parsed.errorDetails),
            started_at: parsed.startedAt ? new Date(parsed.startedAt) : existing.started_at,
            completed_at: parsed.completedAt ? new Date(parsed.completedAt) : existing.completed_at,
            cancelled_at: parsed.cancelledAt ? new Date(parsed.cancelledAt) : existing.cancelled_at,
            cancellation_reason: parsed.cancellationReason ?? existing.cancellation_reason,
            updated_at: now(),
          })
          .where(eq(task_runs.id, id))
          .returning()
          .get();
        if (
          updated &&
          existing.status !== updated.status &&
          (["cancelled", "failed", "error", "skipped"].includes(updated.status) ||
            existing.status === "cancelled")
        ) {
          const timestamp = now();
          tx.insert(task_run_followups)
            .values({
              id: createId(),
              task_id: updated.task_id,
              run_id: updated.id,
              kind: "lifecycle",
              status: "answered",
              body:
                existing.status === "cancelled"
                  ? "Execution resumed. Further replies continue the same session."
                  : (updated.cancellation_reason ??
                    updated.error_message ??
                    `Execution ${updated.status}.`),
              created_at: timestamp,
              updated_at: timestamp,
            })
            .run();
        }
        if (updated && ["cancelled", "skipped"].includes(updated.status)) {
          tx.update(task_run_followups)
            .set({ status: "cancelled", updated_at: now() })
            .where(
              and(
                eq(task_run_followups.run_id, id),
                eq(task_run_followups.kind, "scheduled_wait"),
                inArray(task_run_followups.status, ["queued", "blocked"]),
              ),
            )
            .run();
        }
        return updated;
      });

      if (!row) return undefined;

      return mapTaskRunWithReplyState(options.db, options.config, row);
    },

    async setRunStatus(
      id: string,
      status: TaskRunStatus,
      input: Omit<UpdateTaskRunInput, "status"> = {},
    ): Promise<TaskRun | undefined> {
      const run = await service.updateRun(id, { ...input, status });

      if (run) {
        await applyTaskStatusForTerminalRun(run);
      }

      return run;
    },

    async setRunResultText(
      taskRunId: string,
      agentId: string,
      resultText: string,
    ): Promise<TaskRun> {
      const parsed = setTaskRunResultInputSchema.parse({ taskRunId, resultText });
      await requireWritableRun(parsed.taskRunId, agentId);
      const updated = await service.updateRun(parsed.taskRunId, { resultText: parsed.resultText });

      if (!updated) {
        throw new NotFoundError("Task run not found.");
      }

      return updated;
    },

    async addRunArtifact(
      taskRunId: string,
      agentId: string,
      artifact: TaskRunArtifact,
    ): Promise<TaskRun> {
      const parsed = addTaskRunArtifactInputSchema.parse({ taskRunId, artifact });
      const run = await requireWritableRun(parsed.taskRunId, agentId);

      // Artifacts are conversation-anchored; resolve the run's own conversation
      // and record the artifact there.
      const conversation = await options.db.query.conversations.findFirst({
        where: (table, operators) => operators.eq(table.task_run_id, parsed.taskRunId),
        columns: { id: true },
      });

      if (!conversation) {
        throw new NotFoundError("Task run session not found.");
      }

      await artifactService.create({
        conversationId: conversation.id,
        title: parsed.artifact.title,
        description: parsed.artifact.description,
        type: parsed.artifact.type,
        link: parsed.artifact.link,
      });

      const refreshed = await service.getRunById(run.id);

      if (!refreshed) {
        throw new NotFoundError("Task run not found.");
      }

      return refreshed;
    },

    async markRunNeedsHumanReview(
      taskRunId: string,
      agentId: string,
      reason?: string,
      question?: string,
      suggestedReplies?: string[],
    ): Promise<TaskRun> {
      const parsed = markTaskRunNeedsReviewInputSchema.parse({
        taskRunId,
        reason,
        question,
        suggestedReplies,
      });
      await requireWritableRun(parsed.taskRunId, agentId);
      const reviewQuestion = parsed.question
        ? reviewQuestionSchema.parse({
            question: parsed.question,
            suggestedReplies: parsed.suggestedReplies,
          })
        : undefined;
      const [updated] = await options.db
        .update(task_runs)
        .set({
          needs_human_review: true,
          human_review_reason: parsed.reason ?? null,
          review_question_json: reviewQuestion ? JSON.stringify(reviewQuestion) : null,
          updated_at: now(),
        })
        .where(eq(task_runs.id, parsed.taskRunId))
        .returning();

      if (!updated) {
        throw new NotFoundError("Task run not found.");
      }

      return mapTaskRunWithReplyState(options.db, options.config, updated);
    },
  };
}
