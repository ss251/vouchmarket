/** Live updates (docs/api.md, section 4): the Server-Sent Events stream and GET /v1/events share these types. */
import type { AgentName, Decimal, IsoTime, TxRef } from "./common.ts";
import type { AgentStatus, Approval, Bid, Delisting, Ipo, Nav, Price, Trade, TreasuryRefusal } from "./objects.ts";

/** Every `event` name the stream sends. */
export const EVENT_TYPES = ["price", "nav", "trade", "treasury_refused", "approval", "ipo", "bid", "agent", "delisting", "fleet", "ens", "reset"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** `nav` event: an agent's numbers moved. At most once per 10 s per agent. */
export interface NavEventData {
  agent: AgentName;
  nav: Nav;
  sharePriceUsd: Decimal | null;
  premiumPct: number | null;
  returnPct: number | null;
  alphaPct: number | null;
}

/** `agent` event: an agent's status changed. */
export interface AgentEventData {
  agent: AgentName;
  status: AgentStatus;
  /** The status before the change; nullable for a new agent. */
  previous: AgentStatus | null;
}

/** `fleet` event: `spawned` (a new variant's name is made), `listed` or `removed`. */
export interface FleetEventData {
  kind: "spawned" | "listed" | "removed";
  name: AgentName;
  /** The delisted agent a new variant replaces; nullable. */
  previous: AgentName | null;
}

/** `ens` event: an agent wrote one of its own records (`nav`, `holdings`, `last-trade`). */
export interface EnsEventData {
  agent: AgentName;
  key: string;
  value: string;
  tx: TxRef;
}

/** Maps each event type to its `data.data` payload. Each payload is the full current object, not a diff. */
export interface EventPayloads {
  price: Price;
  nav: NavEventData;
  trade: Trade;
  treasury_refused: TreasuryRefusal;
  approval: Approval;
  ipo: Ipo;
  bid: Bid;
  agent: AgentEventData;
  delisting: Delisting;
  fleet: FleetEventData;
  ens: EnsEventData;
  reset: Record<string, never>;
}

/** Maps each event type to its `agent` field: the agent the event concerns, `null` for `price` and `reset`. */
export interface EventAgents {
  price: null;
  nav: AgentName;
  trade: AgentName;
  treasury_refused: AgentName;
  approval: AgentName;
  ipo: AgentName;
  bid: AgentName;
  agent: AgentName;
  delisting: AgentName;
  fleet: AgentName;
  ens: AgentName;
  reset: null;
}

/** One event as sent on the stream's `data:` line and kept in the buffer. */
export type StreamEvent = {
  [T in EventType]: {
    /** Sequence number; only grows. */
    seq: number;
    type: T;
    time: IsoTime;
    /** The agent the event concerns (what the `agent` filter matches); `null` for `price` and `reset`. */
    agent: EventAgents[T];
    data: EventPayloads[T];
  };
}[EventType];

/** An event before the bus assigns its sequence number. */
export type NewStreamEvent = {
  [T in EventType]: Omit<Extract<StreamEvent, { type: T }>, "seq">;
}[EventType];

/** Number of events the server keeps for replay. */
export const EVENT_BUFFER_SIZE = 2000;

/** Seconds between `: keep-alive` comments. */
export const STREAM_KEEP_ALIVE_SECONDS = 15;

/** The `retry:` value, in milliseconds, sent once at the start of a stream. */
export const STREAM_RETRY_MS = 3000;
