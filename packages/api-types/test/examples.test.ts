import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_HTTP_STATUS, EVENT_TYPES, LIST_ROUTES } from "../src/index.ts";
import type { Agent, AgentSummary, Approval, Bid, EventsResponse, Fleet, Ipo, Market, Portfolio, Price, StreamEvent, Trade, TreasuryRefusal } from "../src/index.ts";
import { agent, apiError, bareSchemas, dataSchemas, envelope, listEnvelope, streamEvent } from "./schemas.ts";
import { validate } from "./validator.ts";

const DIR = join(import.meta.dir, "..", "examples");
interface IndexEntry {
  file: string;
  method: string;
  path: string;
  query?: string;
  status: number;
  type: string;
  list?: boolean;
  envelope?: boolean;
  request?: { file: string; type: string };
}
const read = (file: string) => JSON.parse(readFileSync(join(DIR, file), "utf8"));
const index: IndexEntry[] = read("index.json");
const data = <T>(file: string): T => read(file).data as T;
const list = <T>(file: string): T[] => read(file).data as T[];

describe("examples are listed and match their types", () => {
  test("every example file is in index.json and every entry exists", () => {
    const listed = new Set<string>(["index.json", "stream.sse"]);
    for (const e of index) {
      listed.add(e.file);
      if (e.request) listed.add(e.request.file);
    }
    expect(readdirSync(DIR).filter((f) => !listed.has(f))).toEqual([]);
    expect([...listed].filter((f) => !readdirSync(DIR).includes(f))).toEqual([]);
  });

  test("every route of docs/api.md section 3 has an example", () => {
    const routes = new Set(index.filter((e) => e.status === 200).map((e) => e.method + " " + e.path.replace(/vouchmarket\.eth/g, "").replace(/\/v1\/(agents|ipos)\/[a-z0-9-]+\.?/, "/v1/$1/:name").replace(/\/v1\/portfolio\/0x[0-9a-fA-F]+/, "/v1/portfolio/:address").replace(/\/v1\/approvals\/apr_\d+/, "/v1/approvals/:id").replace(/\/v1\/prices\/tnvda/, "/v1/prices/:symbol")));
    const expected = [
      "GET /v1/health", "GET /v1/market", "GET /v1/agents", "GET /v1/agents/:name", "GET /v1/agents/:name/holdings", "GET /v1/agents/:name/charter",
      "GET /v1/agents/:name/trades", "GET /v1/agents/:name/refusals", "GET /v1/agents/:name/history", "GET /v1/agents/:name/ens", "GET /v1/agents/:name/delisting",
      "GET /v1/ipos", "GET /v1/ipos/:name", "GET /v1/ipos/:name/bids", "POST /v1/ipos/:name/bids/prepare", "POST /v1/ipos/:name/claim/prepare",
      "POST /v1/agents/:name/quote", "POST /v1/swaps/prepare", "POST /v1/agents/:name/redeem/prepare", "GET /v1/portfolio/:address",
      "GET /v1/approvals", "GET /v1/approvals/:id", "POST /v1/approvals/:id/prepare", "POST /v1/approvals/:id/submit",
      "GET /v1/prices", "GET /v1/prices/:symbol", "GET /v1/prices/:symbol/history", "GET /v1/signals", "GET /v1/fleet", "GET /v1/delistings", "GET /v1/events",
    ];
    expect(expected.filter((r) => !routes.has(r))).toEqual([]);
  });

  for (const e of index) {
    test(e.file + " (" + e.method + " " + e.path + ")", () => {
      const body = read(e.file);
      const schema = bareSchemas[e.type] ?? dataSchemas[e.type];
      expect(schema).toBeDefined();
      const full = bareSchemas[e.type] ? schema! : e.list ? listEnvelope(schema!) : envelope(schema!);
      expect(validate(full, body)).toEqual([]);
      if (e.type === "ApiError") expect(ERROR_HTTP_STATUS[body.error.code as keyof typeof ERROR_HTTP_STATUS]).toBe(e.status);
      if (e.request) expect(validate(bareSchemas[e.request.type]!, read(e.request.file))).toEqual([]);
    });
  }

  test("list routes in the index agree with LIST_ROUTES", () => {
    const fromIndex = new Set(index.filter((e) => e.list).map((e) => "GET " + e.path.replace(/\/v1\/(agents|ipos)\/[a-z0-9-]+\.vouchmarket\.eth/, "/v1/$1/:name")));
    for (const r of fromIndex) expect(LIST_ROUTES as readonly string[]).toContain(r);
  });

  test("the validators reject drift", () => {
    const sample = read("agent-ai-bull.json");
    const schema = envelope(agent);
    const missing = structuredClone(sample);
    delete missing.data.operator;
    expect(validate(schema, missing).join("\n")).toContain("operator: missing");
    const extra = structuredClone(sample);
    extra.data.surprise = 1;
    expect(validate(schema, extra).join("\n")).toContain("surprise: not in the type");
    const badEnum = structuredClone(sample);
    badEnum.data.status = "live";
    expect(validate(schema, badEnum).join("\n")).toContain("status");
    const number = structuredClone(sample);
    number.data.nav.navUsd = 51339.86;
    expect(validate(schema, number).join("\n")).toContain("navUsd");
    const badAddress = structuredClone(sample);
    badAddress.data.operator = badAddress.data.operator.toLowerCase();
    expect(validate(schema, badAddress).join("\n")).toContain("checksummed");
    expect(validate(apiError, { error: { code: "teapot", message: "x" } }).length).toBeGreaterThan(0);
  });
});

describe("examples agree with each other", () => {
  const names = ["ai-bull", "fedwatch", "momentum", "momentum-v2"];
  const agents = Object.fromEntries(names.map((n) => [n, data<Agent>("agent-" + n + ".json")]));
  const summaries = list<AgentSummary>("agents.json");

  test("the four agents are in the lifecycle states the task names", () => {
    expect(names.map((n) => agents[n]!.status)).toEqual(["listed", "listed", "redeemable", "auction"]);
    expect(agents["momentum"]!.delisting?.reason).toBe("nav_floor");
    expect(agents["momentum"]!.delisting?.replacement).toBe("momentum-v2.vouchmarket.eth");
    expect(agents["momentum-v2"]!.lineage.previous).toBe("momentum.vouchmarket.eth");
  });

  test("each summary is the matching fields of its agent", () => {
    for (const s of summaries) {
      const a = agents[s.label]!;
      const { strategy: sStrategy, ...sRest } = s;
      const { strategy: aStrategy, ...aRest } = a;
      const { navUsd, navPerShareUsd, ...sShared } = sRest;
      expect(aRest).toMatchObject(sShared);
      expect(a.nav?.navUsd ?? null).toBe(navUsd);
      expect(a.nav?.navPerShareUsd ?? null).toBe(navPerShareUsd);
      expect(aStrategy.id).toBe(sStrategy.id);
      expect(aStrategy.summary).toBe(sStrategy.summary);
    }
    expect(summaries.map((s) => s.label).sort()).toEqual([...names].sort());
  });

  test("the leaderboard is sorted by return, nulls last", () => {
    const r = summaries.map((s) => s.returnPct);
    expect(r).toEqual([2.68, 2.42, -15.8, null]);
  });

  test("NAV, premium, return and alpha follow from the holdings", () => {
    for (const a of Object.values(agents)) {
      if (!a.nav) {
        expect([a.sharePriceUsd, a.premiumPct, a.returnPct, a.spyReturnPct, a.alphaPct, a.pool]).toEqual([null, null, null, null, null, null]);
        continue;
      }
      const holdings = a.holdings.reduce((s, h) => s + Number(h.valueUsd), 0);
      expect(Number(a.nav.holdingsUsd)).toBeCloseTo(holdings, 5);
      expect(Number(a.nav.navUsd)).toBeCloseTo(Number(a.nav.cashUsd) + holdings, 5);
      expect(Number(a.nav.navPerShareUsd)).toBeCloseTo(Number(a.nav.navUsd) / Number(a.nav.sharesOutstanding), 5);
      expect(a.returnPct!).toBeCloseTo((Number(a.nav.navPerShareUsd) / Number(a.ipoPriceUsd) - 1) * 100, 1);
      expect(a.alphaPct!).toBeCloseTo(a.returnPct! - a.spyReturnPct!, 5);
      if (a.sharePriceUsd) expect(a.premiumPct!).toBeCloseTo((Number(a.sharePriceUsd) / Number(a.nav.navPerShareUsd) - 1) * 100, 1);
      else expect(a.premiumPct).toBeNull();
      for (const h of a.holdings) {
        expect(h.weightPct).toBeCloseTo((Number(h.valueUsd) / Number(a.nav.navUsd)) * 100, 1);
        expect(h.weightPct).toBeLessThanOrEqual(h.maxWeightPct);
        expect(Number(h.pnlUsd)).toBeCloseTo(Number(h.valueUsd) - Number(h.costUsd), 5);
        expect(a.charter.assets.map((x) => x.symbol)).toContain(h.symbol);
      }
    }
  });

  test("a halted pool has no share price", () => {
    expect(agents["momentum"]!.pool?.halted).toBe(true);
    expect(agents["momentum"]!.sharePriceUsd).toBeNull();
    expect(agents["ai-bull"]!.pool?.halted).toBe(false);
  });

  test("the holdings and charter routes repeat the agent's own", () => {
    expect(data<{ holdings: unknown }>("agent-ai-bull-holdings.json").holdings).toEqual(agents["ai-bull"]!.holdings);
    expect(data("agent-ai-bull-charter.json")).toEqual(agents["ai-bull"]!.charter);
    expect(data("agent-ai-bull-ens.json")).toEqual(agents["ai-bull"]!.ens);
    expect(data("agent-momentum-delisting.json")).toEqual(agents["momentum"]!.delisting!);
    expect(list<AgentSummary>("delistings.json").map((s) => s.name)).toEqual(["momentum.vouchmarket.eth"]);
  });

  test("the charter hash is the same on the agent and on its name", () => {
    for (const a of Object.values(agents)) expect(a.ens.records.data["charter-hash"]).toBe(a.charter.hash);
  });

  test("the five test stocks are priced and the holdings use those prices", () => {
    const prices = list<Price>("prices.json");
    expect(prices.map((p) => p.symbol).sort()).toEqual(["tANT", "tCOIN", "tNVDA", "tSPCX", "tSPY"]);
    const bySymbol = new Map(prices.map((p) => [p.symbol, p]));
    for (const a of Object.values(agents)) for (const h of a.holdings) expect(h.priceUsd).toBe(bySymbol.get(h.symbol)!.priceUsd);
    expect(data<Price>("price-tnvda.json")).toEqual(bySymbol.get("tNVDA")!);
    const hist = data<{ points: Array<{ priceUsd: string }> }>("price-tnvda-history.json").points;
    expect(hist[hist.length - 1]!.priceUsd).toBe(bySymbol.get("tNVDA")!.priceUsd);
  });

  test("the fleet, market and IPO list agree with the agents", () => {
    const fleet = data<Fleet>("fleet.json");
    expect(fleet.agents.map((f) => [f.name, f.status])).toEqual(names.map((n) => [agents[n]!.name, agents[n]!.status]));
    expect(fleet.agents.find((f) => f.name === "momentum-v2.vouchmarket.eth")!.previous).toBe("momentum.vouchmarket.eth");
    const market = data<Market>("market.json");
    for (const status of Object.keys(market.counts) as Array<keyof Market["counts"]>) expect(market.counts[status]).toBe(names.filter((n) => agents[n]!.status === status).length);
    const listedNav = summaries.filter((s) => s.status === "listed").reduce((s, x) => s + Number(x.navUsd), 0);
    expect(Number(market.totals.navUsd)).toBeCloseTo(listedNav, 5);
    expect(Number(market.totals.paidOutUsd)).toBeCloseTo(Number(agents["momentum"]!.delisting!.redemption!.paidUsd), 5);
    expect(market.contracts.charterSettlement).toBe(agents["ai-bull"]!.charter.settlement);
    const ipos = list<Ipo>("ipos-all.json");
    expect(ipos.map((i) => i.endsAt)).toEqual([...ipos.map((i) => i.endsAt)].sort());
    expect(list<Ipo>("ipos.json").map((i) => i.agent)).toEqual(["momentum-v2.vouchmarket.eth"]);
    for (const i of ipos) expect(i.raiseTo).toBe(agents[i.agent.split(".")[0]!]!.treasury.address);
  });

  test("IPO sums add up", () => {
    for (const i of list<Ipo>("ipos-all.json")) {
      expect(i.soldPct).toBe(Math.round((Number(i.soldShares) / Number(i.sharesForSale)) * 100));
      expect(Number(i.raisedUsd)).toBeCloseTo(Number(i.soldShares) * Number(i.clearingPriceUsd), 4);
      expect(Number(i.clearingPriceUsd)).toBeGreaterThanOrEqual(Number(i.floorPriceUsd));
      if (i.result) {
        expect(i.status).toBe("listed");
        expect(Number(i.result.toTreasuryUsd) + Number(i.result.toPoolUsd)).toBeCloseTo(Number(i.result.raisedUsd), 5);
      } else expect(i.status).toBe("auction");
    }
    const bids = list<Bid>("ipo-momentum-v2-bids.json");
    const ipo = data<Ipo>("ipo-momentum-v2.json");
    const filled = bids.reduce((s, b) => s + Number(b.filledShares), 0);
    expect(filled).toBeCloseTo(Number(ipo.soldShares), 5);
    expect(bids.reduce((s, b) => s + Number(b.spentUsd), 0)).toBeCloseTo(Number(ipo.raisedUsd), 5);
    expect(bids.length).toBe(ipo.bidders);
    expect(bids.find((b) => b.status === "outbid")!.maxPriceUsd < ipo.clearingPriceUsd).toBe(true);
  });

  test("trades include the refusals and the refused trade that became a held one", () => {
    const trades = list<Trade>("agent-ai-bull-trades.json");
    expect(new Set(trades.map((t) => t.id)).size).toBe(trades.length);
    const times = trades.map((t) => t.time);
    expect(times).toEqual([...times].sort().reverse());
    const refused = trades.filter((t) => t.status === "refused");
    for (const t of refused) {
      expect(t.fillPriceUsd).toBeNull();
      expect(t.refusal).not.toBeNull();
    }
    for (const t of trades.filter((x) => x.status !== "refused")) expect(t.refusal).toBeNull();
    const assetRefusal = refused.find((t) => t.refusal!.code === "asset_not_allowed")!;
    expect(assetRefusal.symbol).toBe("tCOIN");
    expect(agents["ai-bull"]!.charter.assets.map((a) => a.symbol)).not.toContain("tCOIN");
    const over = refused.find((t) => t.refusal!.code === "over_limit")!;
    const held = trades.find((t) => t.status === "held")!;
    expect(held.symbol).toBe(over.symbol);
    expect(held.notionalUsd).toBe(over.notionalUsd);
    expect(held.path).toBe("held");
    expect(Date.parse(held.time)).toBeGreaterThan(Date.parse(over.time));
    expect(Number(over.notionalUsd)).toBeGreaterThan(Number(agents["ai-bull"]!.charter.autoLimitUsd));
    const spent = trades.filter((t) => t.status === "filled" || t.status === "approved").reduce((s, t) => s + Number(t.notionalUsd), 0);
    expect(Number(agents["ai-bull"]!.charter.spentTodayUsd)).toBeCloseTo(spent, 5);
    const last = trades.find((t) => t.status === "filled")!;
    expect(agents["ai-bull"]!.lastTrade).toEqual({ side: last.side, symbol: last.symbol, notionalUsd: last.notionalUsd, reason: last.reason, time: last.time });
  });

  test("the refusals list is newest first and agrees with the refused trades", () => {
    const refusals = list<TreasuryRefusal>("agent-ai-bull-refusals.json");
    const trades = list<Trade>("agent-ai-bull-trades.json").filter((t) => t.status === "refused");
    expect(new Set(refusals.map((r) => r.id)).size).toBe(refusals.length);
    const times = refusals.map((r) => r.time);
    expect(times).toEqual([...times].sort().reverse());
    for (const r of refusals) {
      expect(r.treasury).toBe(agents["ai-bull"]!.treasury.address);
      expect(r.tx.url.endsWith(r.tx.hash)).toBe(true);
      expect(r.outcome === "reverted" ? r.id === r.tx.hash + ":0" : r.id.startsWith(r.tx.hash + ":")).toBe(true);
    }
    expect(refusals.filter((r) => r.outcome === "reverted").map((r) => r.refusal.code)).toEqual(["signer_not_authorized", "signer_not_authorized"]);
    const failed = refusals.filter((r) => r.outcome === "failed");
    expect(failed.map((r) => r.id)).toEqual(trades.map((t) => t.id));
    for (const r of failed) {
      const t = trades.find((x) => x.id === r.id)!;
      expect([r.call, r.refusal, r.tx, r.time, r.symbol, r.amount]).toEqual(["trade", t.refusal, t.tx, t.time, t.symbol, t.quantity]);
      expect(r.target).toBe(agents["ai-bull"]!.charter.settlement);
    }
    const event = data<EventsResponse>("events.json").events.find((e) => e.type === "treasury_refused")!;
    expect(event.data).toEqual(refusals[0]!);
  });

  test("approvals carry the trades they hold", () => {
    const pending = list<Approval>("approvals.json");
    expect(pending.map((a) => a.status)).toEqual(["pending"]);
    const apr7 = data<Approval>("approval-apr_7.json");
    expect(pending[0]).toEqual(apr7);
    const held = list<Trade>("agent-ai-bull-trades.json").find((t) => t.status === "held")!;
    expect(apr7.trade).toEqual(held);
    expect(held.approval).toEqual({ id: apr7.id, status: "pending" });
    expect(apr7.approvers).toEqual([agents["ai-bull"]!.treasury.sponsor]);
    expect(data<Portfolio>("portfolio-sponsor.json").approvals).toEqual([apr7]);
    const apr12 = data<Approval>("approval-apr_12.json");
    expect(apr12.kind).toBe("liquidation");
    expect(apr12.approvers).toEqual([agents["momentum"]!.treasury.guardian]);
    expect(agents["momentum"]!.delisting!.liquidation.approvalId).toBe(apr12.id);
    const submitted = data<Approval>("approval-apr_7-submit.json");
    expect(submitted.id).toBe(apr7.id);
    expect(submitted.status).toBe("approved");
    expect(submitted.decision).not.toBeNull();
  });

  test("the portfolio positions follow from the agents", () => {
    const p = data<Portfolio>("portfolio.json");
    const redeemable = p.positions.find((x) => x.status === "redeemable")!;
    expect(redeemable.sharePriceUsd).toBeNull();
    expect(redeemable.valueUsd).toBe(redeemable.navValueUsd);
    expect(redeemable.redeemable?.open).toBe(true);
    const redeem = data<{ quote: { payoutPerShareUsd: string } }>("agent-momentum-redeem-prepare.json");
    expect(redeem.quote.payoutPerShareUsd).toBe(agents["momentum"]!.delisting!.redemption!.payoutPerShareUsd);
    expect(Number(p.valueUsd)).toBeCloseTo(p.positions.reduce((s, x) => s + Number(x.valueUsd), 0), 5);
    expect(Number(p.pnlUsd)).toBeCloseTo(p.positions.reduce((s, x) => s + Number(x.pnlUsd), 0), 5);
    expect(p.bids.every((b) => ["active", "outbid", "claimable"].includes(b.status))).toBe(true);
    const empty = data<Portfolio>("portfolio-empty.json");
    expect([empty.positions, empty.bids, empty.approvals]).toEqual([[], [], []]);
  });

  test("every example is dated before its asOf, and transaction links carry their hash", () => {
    const walk = (x: unknown, visit: (k: string, v: unknown, parent: Record<string, unknown>) => void) => {
      if (Array.isArray(x)) x.forEach((i) => walk(i, visit));
      else if (typeof x === "object" && x !== null) for (const [k, v] of Object.entries(x)) (visit(k, v, x as Record<string, unknown>), walk(v, visit));
    };
    for (const e of index) {
      const body = read(e.file);
      if (!body.asOf) continue;
      walk(body.data, (k, v, parent) => {
        if (k === "hash" && typeof parent["url"] === "string") expect(String(parent["url"]).endsWith(String(v))).toBe(true);
        if (k === "time" && typeof v === "string" && e.file !== "price-tnvda-history.json") expect(Date.parse(v)).toBeLessThanOrEqual(Date.parse(body.asOf.time));
      });
    }
  });

  test("every address in every example is checksummed", async () => {
    const { getAddress } = await import("viem");
    const re = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;
    for (const f of readdirSync(DIR).filter((x) => x.endsWith(".json"))) {
      for (const m of readFileSync(join(DIR, f), "utf8").match(re) ?? []) {
        const hex = m.slice(2);
        if (hex === hex.toLowerCase() && /^0x00000000/.test(m)) continue;
        expect(String(getAddress(m.toLowerCase() as `0x${string}`))).toBe(m);
      }
    }
  });
});

describe("the stream examples", () => {
  const response = data<EventsResponse>("events.json");

  test("every event type but reset appears, with growing sequence numbers", () => {
    const types = new Set(response.events.map((e) => e.type));
    for (const t of EVENT_TYPES.filter((x) => x !== "reset")) expect(types.has(t)).toBe(true);
    const seqs = response.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(response.last).toBe(seqs[seqs.length - 1]!);
    const times = response.events.map((e) => e.time);
    expect(times).toEqual([...times].sort());
  });

  test("an event's agent is the agent its payload names", () => {
    for (const e of response.events) {
      const d = e.data as unknown as { agent?: string; name?: string };
      if (e.type === "price") expect(e.agent).toBeNull();
      else if (e.type === "delisting") expect(e.agent).toBe("momentum.vouchmarket.eth");
      else expect(e.agent).toBe(d.agent ?? d.name ?? null);
    }
  });

  test("stream.sse is the same events in wire format", () => {
    const text = readFileSync(join(DIR, "stream.sse"), "utf8");
    const blocks = text.trim().split("\n\n");
    expect(blocks[0]).toBe("retry: 3000");
    expect(blocks).toContain(": keep-alive");
    const parsed: StreamEvent[] = [];
    for (const b of blocks.slice(1)) {
      if (b.startsWith(":")) continue;
      const lines = b.split("\n");
      const id = lines[0]!.replace("id: ", "");
      const type = lines[1]!.replace("event: ", "");
      const event = JSON.parse(lines[2]!.replace("data: ", "")) as StreamEvent;
      expect(validate(streamEvent, event)).toEqual([]);
      expect(String(event.seq)).toBe(id);
      expect(String(event.type)).toBe(type);
      parsed.push(event);
    }
    expect(parsed).toEqual(response.events);
  });
});
