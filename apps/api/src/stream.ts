import { EVENT_TYPES, STREAM_KEEP_ALIVE_SECONDS, STREAM_RETRY_MS } from "@agentic-markets/api-types";
import type { EventType, StreamEvent } from "@agentic-markets/api-types";
import type { Clock, Scheduler } from "./clock.ts";
import { isoTime } from "./clock.ts";
import type { EventBus } from "./events.ts";
import { csvParam, normalizeAgentName } from "./http.ts";
import { badRequest } from "./errors.ts";

export interface EventFilter {
  types: ReadonlySet<EventType> | null;
  agent: string | null;
}

/** Reads the `types` and `agent` query parameters shared by the stream and GET /v1/events. */
export function parseEventFilter(params: URLSearchParams, parent: string): EventFilter {
  const types = params.get("types") ? new Set(csvParam(params, "types", EVENT_TYPES, [])) : null;
  const rawAgent = params.get("agent");
  const agent = rawAgent ? normalizeAgentName(rawAgent, parent) : null;
  if (rawAgent && agent === null) throw badRequest("agent", `"${rawAgent}" is not an agent name.`);
  return { types, agent };
}

export const matches = (event: StreamEvent, filter: EventFilter): boolean =>
  event.type === "reset" || ((filter.types === null || filter.types.has(event.type)) && (filter.agent === null || event.agent === filter.agent));

const frame = (event: StreamEvent) => `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

export const STREAM_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};

/**
 * Opens the event stream (docs/api.md, section 4): `retry:` once, a replay of what a reconnecting
 * client missed, then live events and a keep-alive comment on a timer. When the gap is older than the
 * buffer, or the client's id is ahead of this server's, it sends one `reset` event instead.
 */
export function openStream(req: Request, params: URLSearchParams, deps: { bus: EventBus; clock: Clock; scheduler: Scheduler; parent: string }, headers: Record<string, string>): Response {
  const filter = parseEventFilter(params, deps.parent);
  const encoder = new TextEncoder();
  const header = req.headers.get("last-event-id");
  const lastId = header !== null && /^\d+$/.test(header.trim()) ? Number(header.trim()) : null;
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (text: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          cleanup();
        }
      };
      send(`retry: ${STREAM_RETRY_MS}\n\n`);

      const newest = deps.bus.last();
      if (lastId !== null) {
        const oldest = deps.bus.oldest();
        const gap = lastId > newest || (oldest !== null && oldest > lastId + 1);
        if (gap) {
          const reset: StreamEvent = { seq: newest, type: "reset", time: isoTime(deps.clock.now()), agent: null, data: {} };
          send(frame(reset));
        } else {
          for (const event of deps.bus.since(lastId)) if (matches(event, filter)) send(frame(event));
        }
      }

      const unsubscribe = deps.bus.subscribe((event) => {
        if (matches(event, filter)) send(frame(event));
      });
      const timer = deps.scheduler.every(STREAM_KEEP_ALIVE_SECONDS * 1000, () => send(": keep-alive\n\n"));
      cleanup = () => {
        if (!open) return;
        open = false;
        unsubscribe();
        timer.stop();
        try {
          controller.close();
        } catch {
          // the client already went away
        }
      };
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, { headers: { ...STREAM_HEADERS, ...headers } });
}
