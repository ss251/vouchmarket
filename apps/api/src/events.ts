import { EVENT_BUFFER_SIZE } from "@agentic-markets/api-types";
import type { NewStreamEvent, StreamEvent } from "@agentic-markets/api-types";

/** Where the indexer publishes events and where the stream and GET /v1/events read them. */
export interface EventBus {
  /** Assigns the next sequence number, keeps the event for replay and delivers it to every subscriber. */
  publish(event: NewStreamEvent): StreamEvent;
  /** Sequence number of the newest event, 0 before the first. */
  last(): number;
  /** Sequence number of the oldest event still kept, or null when none is. */
  oldest(): number | null;
  /** Events with a sequence number above `seq`, oldest first. */
  since(seq: number): StreamEvent[];
  /** The newest `count` events, oldest first. */
  recent(count: number): StreamEvent[];
  subscribe(listener: (event: StreamEvent) => void): () => void;
}

/** An in-memory ring buffer of the newest events. */
export class RingEventBus implements EventBus {
  private readonly ring: Array<StreamEvent | undefined>;
  private seq = 0;
  private readonly listeners = new Set<(event: StreamEvent) => void>();

  constructor(readonly capacity: number = EVENT_BUFFER_SIZE) {
    this.ring = new Array<StreamEvent | undefined>(capacity).fill(undefined);
  }

  publish(event: NewStreamEvent): StreamEvent {
    const stored = { ...event, seq: ++this.seq } as StreamEvent;
    this.ring[(stored.seq - 1) % this.capacity] = stored;
    for (const listener of [...this.listeners]) listener(stored);
    return stored;
  }

  last(): number {
    return this.seq;
  }

  oldest(): number | null {
    return this.seq === 0 ? null : Math.max(1, this.seq - this.capacity + 1);
  }

  since(seq: number): StreamEvent[] {
    const from = Math.max(seq + 1, this.oldest() ?? 1);
    const out: StreamEvent[] = [];
    for (let s = from; s <= this.seq; s++) out.push(this.ring[(s - 1) % this.capacity]!);
    return out;
  }

  recent(count: number): StreamEvent[] {
    return this.since(this.seq - count);
  }

  subscribe(listener: (event: StreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
