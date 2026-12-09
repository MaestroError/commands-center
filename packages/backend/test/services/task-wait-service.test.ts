import { createWaitToolDefinitions } from "../../src/mcp/cc-managed/groups/cc-default/tools/wait-tools.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { agents, task_runs, task_run_followups, task_subtasks } from "../../src/db/schema/index.js";
import { createTaskService } from "../../src/services/task-service.js";
import { createTaskWaitService } from "../../src/services/task-wait-service.js";
import { createTaskReplyQueueService } from "../../src/services/task-reply-queue-service.js";
import { createTestDatabase } from "../helpers/db.js";

describe("scheduled task waits", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let tasks: ReturnType<typeof createTaskService>;
  let waits: ReturnType<typeof createTaskWaitService>;
  let queue: ReturnType<typeof createTaskReplyQueueService>;
  let runId: string;
  const at = new Date("2026-12-07T10:00:00Z");
  beforeEach(async () => {
    database = await createTestDatabase();
    const db = database.client.db;
    tasks = createTaskService({ db, config: database.config });
    waits = createTaskWaitService(db);
    queue = createTaskReplyQueueService(db);
    db.insert(agents)
      .values({
        id: "owner",
        slug: "owner",
        name: "Owner",
        default_model: "openai/test",
        role: "Coordinate",
        instructions: "Help",
        capabilities_json: "{}",
        status: "active",
        created_at: at,
        updated_at: at,
      })
      .run();
    const task = await tasks.create({ agentId: "owner", title: "Wait for access" });
    const run = await tasks.queueTask({ taskId: task.id, triggerSource: "manual" });
    runId = run.id;
    await tasks.setRunStatus(runId, "running");
  });
  afterEach(async () => database?.cleanup());
  const schedule = (reason = "drive_access", requestId = "one") =>
    waits.schedule(runId, { minutes: 60, reason }, requestId, at);

  it("creates the exact fixed wake-up message", () => {
    expect(schedule().body).toBe(
      "Your scheduled 60-minute wait is due. Waiting reason: drive_access. Attempt: 1 of 3.",
    );
  });
  it("stores the due time", () => {
    expect(schedule().dueAt).toBe("2026-12-07T11:00:00.000Z");
  });
  it.each(["drive access", "drive/access", "DriveAccess", "drive__access", "a".repeat(49)])(
    "rejects invalid reason %s",
    (reason) => {
      expect(() => schedule(reason)).toThrow();
    },
  );
  it("rejects a free-form continuation field", () => {
    expect(() =>
      waits.schedule(runId, { minutes: 60, reason: "drive_access", prompt: "Do this" }, "one", at),
    ).toThrow();
  });
  it.each([0, 1441, 1.5])("rejects invalid minutes %s", (minutes) => {
    expect(() => waits.schedule(runId, { minutes, reason: "drive_access" }, "one", at)).toThrow();
  });
  it("deduplicates the same tool call", () => {
    expect(schedule().id).toBe(schedule().id);
  });
  it("rejects another pending timer", () => {
    schedule();
    expect(() => schedule("support_reply", "two")).toThrow("pending wait");
  });
  it("counts cancelled waits across nonconsecutive reasons", () => {
    for (let i = 0; i < 3; i++) {
      queue.cancel(schedule("drive_access", `drive-${i}`).id, runId);
      queue.cancel(schedule("support_reply", `support-${i}`).id, runId);
    }
    expect(() => schedule("drive_access", "four")).toThrow("mark_needs_human_review");
  });
  it("replays a call after its reason budget is exhausted", () => {
    let id = "";
    for (let i = 0; i < 3; i++) {
      id = schedule("drive_access", `drive-${i}`).id;
      queue.cancel(id, runId);
    }
    expect(schedule("drive_access", "drive-2").id).toBe(id);
  });
  it("does not strand completion when its timer is cancelled before the write", async () => {
    const timer = schedule();
    const updateRun = tasks.updateRun.bind(tasks);
    vi.spyOn(tasks, "updateRun").mockImplementationOnce(async (id, input) => {
      queue.cancel(timer.id, runId);
      return updateRun(id, input);
    });
    await tasks.setRunStatus(runId, "completed");
    expect((await tasks.getRunById(runId))?.status).toBe("completed");
  });
  it("preserves review when cancellation happens before task status propagation", async () => {
    const timer = schedule();
    const updateRun = tasks.updateRun.bind(tasks);
    vi.spyOn(tasks, "updateRun").mockImplementationOnce(async (id, input) => {
      const result = await updateRun(id, input);
      queue.cancel(timer.id, runId);
      return result;
    });
    const run = await tasks.setRunStatus(runId, "completed");
    expect((await tasks.get(run!.taskId))?.status).toBe("review");
  });
  it("keeps a completed turn waiting", async () => {
    schedule();
    expect((await tasks.setRunStatus(runId, "completed"))?.status).toBe("waiting");
  });
  it("does not select a future timer", async () => {
    schedule();
    await tasks.setRunStatus(runId, "completed");
    expect(queue.next("owner", at)).toBeUndefined();
  });
  it("selects a timer at its deadline", async () => {
    const timer = schedule();
    await tasks.setRunStatus(runId, "completed");
    expect(queue.next("owner", new Date(timer.dueAt!))?.reply.id).toBe(timer.id);
  });
  it("rejects an early atomic claim", async () => {
    const timer = schedule();
    const run = await tasks.setRunStatus(runId, "completed");
    expect(queue.claim(timer.id, run!, 0, at)).toBe(false);
  });
  it("lets an ordinary reply pass a future timer", async () => {
    schedule();
    const run = await tasks.setRunStatus(runId, "completed");
    const reply = await tasks.insertFollowup(run!, { body: "Access granted" });
    expect(queue.next("owner", at)?.reply.id).toBe(reply.id);
  });
  it.each([{ needsHumanReview: true }, { outcome: "needs_human_review" as const }])(
    "holds due waits during human review: %j",
    async (review) => {
      const timer = schedule();
      await tasks.setRunStatus(runId, "completed", review);
      expect(queue.next("owner", new Date(timer.dueAt!))).toBeUndefined();
    },
  );
  it.each([{ needsHumanReview: true }, { outcome: "needs_human_review" as const }])(
    "keeps the task in Review with a pending timer: %j",
    async (review) => {
      schedule();
      const run = await tasks.setRunStatus(runId, "completed", review);
      expect((await tasks.get(run!.taskId))?.status).toBe("review");
    },
  );
  it("rejects a stale timer claim after review is requested", async () => {
    const timer = schedule();
    const stale = await tasks.setRunStatus(runId, "completed");
    database.client.db
      .update(task_runs)
      .set({
        needs_human_review: true,
        review_question_json: JSON.stringify({ question: "Grant access?", suggestedReplies: [] }),
      })
      .where(eq(task_runs.id, runId))
      .run();
    expect(queue.claim(timer.id, stale!, 0, new Date(timer.dueAt!))).toBe(false);
    expect((await tasks.getRunById(runId))?.reviewQuestion?.question).toBe("Grant access?");
  });
  it("keeps review status instead of converting it to waiting", async () => {
    schedule();
    await tasks.updateRun(runId, { needsHumanReview: true });
    expect((await tasks.setRunStatus(runId, "completed"))?.status).toBe("completed");
  });
  it.each(["operator_reply", "review_answer"] as const)(
    "allows %s past a held timer",
    async (kind) => {
      const timer = schedule();
      const run = await tasks.setRunStatus(runId, "completed", { needsHumanReview: true });
      const reply = await tasks.insertFollowup(run!, { body: "Granted" });
      database.client.db
        .update(task_run_followups)
        .set({ kind })
        .where(eq(task_run_followups.id, reply.id))
        .run();
      expect(queue.next("owner", new Date(timer.dueAt!))?.reply.id).toBe(reply.id);
      expect(queue.claim(reply.id, run!, 0, new Date(timer.dueAt!))).toBe(true);
    },
  );
  it("keeps counts when the service is recreated", () => {
    for (let i = 0; i < 3; i++) queue.cancel(schedule("drive_access", `${i}`).id, runId);
    waits = createTaskWaitService(database.client.db);
    expect(() => schedule("drive_access", "four")).toThrow("wait_limit_reached");
  });
  it("marks an idle run for review when its final wait is cancelled", async () => {
    const timer = schedule();
    await tasks.setRunStatus(runId, "completed");
    queue.cancel(timer.id, runId);
    expect((await tasks.getRunById(runId))?.needsHumanReview).toBe(true);
  });
  it("does not end an active turn when cancelling its timer", async () => {
    queue.cancel(schedule().id, runId);
    expect((await tasks.getRunById(runId))?.status).toBe("running");
  });
  it("rejects waits outside an active run", async () => {
    await tasks.setRunStatus(runId, "cancelled");
    expect(() => schedule()).toThrow();
  });
  it("does not select stopped timers", async () => {
    const timer = schedule();
    await tasks.setRunStatus(runId, "cancelled");
    expect(queue.next("owner", new Date(timer.dueAt!))).toBeUndefined();
  });
  it("does not allow a wait to target a different run when claiming", async () => {
    const timer = schedule();
    const run = await tasks.setRunStatus(runId, "completed");
    expect(queue.claim(timer.id, { ...run!, id: "another-run" }, 0, new Date(timer.dueAt!))).toBe(
      false,
    );
  });
  it("builds delivery payload without passing the internal followup kind to operator validation", () => {
    const timer = schedule();
    expect(queue.payload(timer.id).body).toBe(timer.body);
  });
  it("does not count failed validation as an attempt", () => {
    expect(() => schedule("bad reason")).toThrow();
    expect(schedule().waitAttempt).toBe(1);
  });
  it("retains reason history after delivery", () => {
    const timer = schedule();
    database.client.db
      .update(task_run_followups)
      .set({ status: "answered" })
      .where(eq(task_run_followups.id, timer.id))
      .run();
    expect(schedule("drive_access", "two").waitAttempt).toBe(2);
  });
  it("cancels scheduled waits when archiving a task", async () => {
    const timer = schedule();
    await tasks.archive(timer.taskId);
    expect(queue.get(timer.id)?.status).toBe("cancelled");
  });
  it("cancels scheduled waits when deleting a task", async () => {
    const timer = schedule();
    await tasks.delete(timer.taskId);
    expect(queue.get(timer.id)?.status).toBe("cancelled");
  });
  it("does not revive timers when a stopped run is continued", async () => {
    const timer = schedule();
    await tasks.setRunStatus(runId, "cancelled");
    await tasks.setRunStatus(runId, "error");
    expect(queue.get(timer.id)?.status).toBe("cancelled");
  });
  it("leaves a delivered timer non-cancellable", () => {
    const timer = schedule();
    database.client.db
      .update(task_run_followups)
      .set({ status: "sending" })
      .where(eq(task_run_followups.id, timer.id))
      .run();
    expect(() => queue.cancel(timer.id, runId)).toThrow();
  });

  it("rejects an untrusted caller at the tool boundary", () => {
    const tool = createWaitToolDefinitions(database.client.db)[0]!;
    expect(() => tool.execute({ minutes: 1, reason: "access" }, { agentSlug: "owner" })).toThrow(
      "trusted task caller",
    );
  });
  it("returns structured needs-review guidance on the fourth wait", async () => {
    for (let i = 0; i < 3; i++) queue.cancel(schedule("drive_access", `${i}`).id, runId);
    const tool = createWaitToolDefinitions(database.client.db)[0]!;
    const result = await tool.execute(
      { minutes: 1, reason: "drive_access" },
      {
        agentSlug: "owner",
        messageID: "message",
        callID: "fourth",
        caller: {
          context: "task_run",
          agentId: "owner",
          agentSlug: "owner",
          taskId: "task",
          taskRunId: runId,
          sessionID: "session",
          ownerSessionID: "session",
        },
      },
    );
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        code: "wait_limit_reached",
        reason: "drive_access",
        attempts: 3,
      },
    });
  });
  it("reconciles cancelling the last reply after its timer was cancelled", async () => {
    const timer = schedule();
    const run = await tasks.setRunStatus(runId, "completed");
    const reply = await tasks.insertFollowup(run!, { body: "Check access now" });
    queue.cancel(timer.id, runId);
    queue.cancel(reply.id, runId);
    expect((await tasks.getRunById(runId))?.needsHumanReview).toBe(true);
  });
  it("reconciles a wait cancelled before the active reply is finalized", async () => {
    const timer = schedule();
    const run = await tasks.getRunById(runId);
    const reply = await tasks.insertFollowup(run!, { body: "Check access now" });
    database.client.db
      .update(task_run_followups)
      .set({ status: "sending" })
      .where(eq(task_run_followups.id, reply.id))
      .run();
    await tasks.setRunStatus(runId, "completed");
    queue.cancel(timer.id, runId);
    await tasks.markFollowupAnswered(reply.id, {
      answerBody: "Waiting for access",
      answeredAt: at.toISOString(),
    });
    expect(await tasks.getRunById(runId)).toMatchObject({
      status: "error",
      needsHumanReview: true,
    });
    expect((await tasks.get(run!.taskId))?.status).toBe("review");
  });
  it.each(["timer", "reply", "assignment"] as const)(
    "preserves waiting after finalization with a remaining %s",
    async (remaining) => {
      const timer = schedule();
      const run = await tasks.getRunById(runId);
      const reply = await tasks.insertFollowup(run!, { body: "Check access now" });
      database.client.db
        .update(task_run_followups)
        .set({ status: "sending" })
        .where(eq(task_run_followups.id, reply.id))
        .run();
      if (remaining === "reply") await tasks.insertFollowup(run!, { body: "Check again" });
      if (remaining === "assignment") {
        database.client.db
          .insert(task_subtasks)
          .values({
            id: "pending-assignment",
            task_id: run!.taskId,
            owner_run_id: runId,
            agent_id: "owner",
            description: "Check access",
            created_at: at,
            updated_at: at,
          })
          .run();
      }
      await tasks.setRunStatus(runId, "completed");
      if (remaining !== "timer") queue.cancel(timer.id, runId);
      await tasks.markFollowupAnswered(reply.id, { answeredAt: at.toISOString() });
      expect(await tasks.getRunById(runId)).toMatchObject({
        status: "waiting",
        needsHumanReview: false,
      });
    },
  );
  it("accepts only one simultaneous scheduling request for a run", async () => {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => schedule("drive_access", "concurrent-one")),
      Promise.resolve().then(() => schedule("support_reply", "concurrent-two")),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  });
});
