// The MCP Tasks extension (io.modelcontextprotocol/tasks, 2026-07-28): a tools/call the server
// chooses to run asynchronously answers with a task handle (resultType "task"), and the client
// polls tasks/get until the task completes, or calls tasks/cancel. A server may hand out a task
// only to a client that declared the extension on that request; every other client gets the
// tool's ordinary result. The tasks live in this process, which is the API's single instance.
// Spec: https://modelcontextprotocol.github.io/ext-tasks/specification/2026-07-28/tasks.html

import { CLIENT_CAPABILITIES_META_KEY, ProtocolError, ProtocolErrorCode, type CallToolResult, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

export type TaskStatus = "working" | "input_required" | "completed" | "cancelled" | "failed";

interface TaskRecord {
  taskId: string;
  /** The agent endpoint that made it; another agent's endpoint cannot read it. */
  label: string;
  status: TaskStatus;
  statusMessage: string;
  createdAt: number;
  lastUpdatedAt: number;
  ttlMs: number;
  pollIntervalMs: number;
  result?: CallToolResult;
  error?: { code: number; message: string };
  abort: AbortController;
}

/** Work that runs as a task when the client takes tasks. */
export interface TaskWork {
  label: string;
  tool: string;
  /** How long the work may run. */
  ttlMs: number;
  pollIntervalMs: number;
  run(signal: AbortSignal): Promise<CallToolResult>;
}

const MAX_TASKS = 1000;
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export class TaskStore {
  private readonly tasks = new Map<string, TaskRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Creates the task and starts its work; the task is readable before this returns. */
  start(work: TaskWork): TaskRecord {
    this.prune();
    const at = this.now();
    const record: TaskRecord = {
      taskId: crypto.randomUUID(),
      label: work.label,
      status: "working",
      statusMessage: `${work.tool} is running.`,
      createdAt: at,
      lastUpdatedAt: at,
      ttlMs: work.ttlMs * 2,
      pollIntervalMs: work.pollIntervalMs,
      abort: new AbortController(),
    };
    this.tasks.set(record.taskId, record);
    void work
      .run(record.abort.signal)
      .then((result) => {
        if (record.status !== "working") return;
        record.result = result;
        record.status = "completed";
        record.statusMessage = result.isError ? `${work.tool} finished with an error.` : `${work.tool} finished.`;
      })
      .catch((error: unknown) => {
        if (record.status !== "working") return;
        record.status = "failed";
        record.error = { code: ProtocolErrorCode.InternalError, message: error instanceof Error ? error.message : String(error) };
        record.statusMessage = `${work.tool} failed.`;
      })
      .finally(() => {
        record.lastUpdatedAt = this.now();
      });
    return record;
  }

  get(taskId: string, label: string): TaskRecord | undefined {
    this.prune();
    const record = this.tasks.get(taskId);
    return record && record.label === label ? record : undefined;
  }

  cancel(record: TaskRecord): void {
    if (record.status !== "working" && record.status !== "input_required") return;
    record.abort.abort();
    record.status = "cancelled";
    record.statusMessage = "Cancelled by the client.";
    record.lastUpdatedAt = this.now();
  }

  /** The Task object of the spec: the handle a tools/call answers with. */
  task(record: TaskRecord): Record<string, unknown> {
    return { taskId: record.taskId, status: record.status, statusMessage: record.statusMessage, createdAt: iso(record.createdAt), lastUpdatedAt: iso(record.lastUpdatedAt), ttlMs: record.ttlMs, pollIntervalMs: record.pollIntervalMs };
  }

  /** The DetailedTask tasks/get answers with: the task plus its result or error once terminal. */
  detail(record: TaskRecord): Record<string, unknown> {
    return { ...this.task(record), ...(record.status === "completed" ? { result: record.result } : {}), ...(record.status === "failed" ? { error: record.error } : {}) };
  }

  size(): number {
    return this.tasks.size;
  }

  close(): void {
    for (const record of this.tasks.values()) record.abort.abort();
    this.tasks.clear();
  }

  private prune(): void {
    const now = this.now();
    for (const [id, record] of this.tasks) if (now > record.createdAt + record.ttlMs) {
      record.abort.abort();
      this.tasks.delete(id);
    }
    while (this.tasks.size >= MAX_TASKS) {
      const oldest = this.tasks.keys().next().value as string;
      this.tasks.get(oldest)?.abort.abort();
      this.tasks.delete(oldest);
    }
  }
}

const unknownTask = (taskId: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, `No task ${taskId} on this endpoint.`);

/** Did this 2026-07-28 request declare the Tasks extension in its client capabilities? */
export function takesTasks(envelope: unknown): boolean {
  const caps = (envelope as Record<string, { extensions?: Record<string, unknown> } | undefined> | undefined)?.[CLIENT_CAPABILITIES_META_KEY];
  return Boolean(caps?.extensions && TASKS_EXTENSION in caps.extensions);
}

/** Advertises the extension on one agent's server and serves tasks/get, tasks/update and tasks/cancel for the tasks that endpoint made. */
export function installTasks(server: McpServer, store: TaskStore, label: string): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });
  const byId = z.looseObject({ taskId: z.string().min(1) });
  const find = (params: unknown) => {
    const { taskId } = params as { taskId: string };
    const record = store.get(taskId, label);
    if (!record) throw unknownTask(taskId);
    return record;
  };
  server.server.setRequestHandler("tasks/get", { params: byId }, (params) => store.detail(find(params)));
  server.server.setRequestHandler("tasks/update", { params: z.looseObject({ taskId: z.string().min(1), inputResponses: z.record(z.string(), z.unknown()).optional() }) }, (params) => {
    find(params);
    return {};
  });
  server.server.setRequestHandler("tasks/cancel", { params: byId }, (params) => {
    store.cancel(find(params));
    return {};
  });
}
