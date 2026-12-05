// The Directed page's data: the API's records turned into the shots, tape entries and records the page shows.
// Every value here comes from the public API; nothing is computed that the API does not establish.
import { get, labelOf } from "./live.js";
import { dedupeFills } from "./records.js";

const MINUS = "\u2212";
const TZ = "Asia/Kolkata";

/* ───────── Formatting (Juice's typography: tabular figures, U+2212 for minus) ───────── */

export const isNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const nfs = new Map();
const nf = (min, max) => {
  const k = min + ":" + max;
  if (!nfs.has(k)) nfs.set(k, new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max }));
  return nfs.get(k);
};
export const DASH = "\u2014";
export const f = {
  px: (v, dp = 4) => (isNum(v) ? Number(v).toFixed(dp) : DASH),
  usd: (v, dp = 2) => (isNum(v) ? nf(dp, dp).format(Number(v)) : DASH),
  // 1,000 when whole, 998.16 otherwise
  amount: (v) => {
    if (!isNum(v)) return DASH;
    const c = Math.round(Number(v) * 100);
    return c % 100 === 0 ? nf(0, 0).format(c / 100) : nf(2, 2).format(c / 100);
  },
  qty: (v) => (isNum(v) ? nf(4, 4).format(Number(v)) : DASH),
  pct: (v, dp = 2) => {
    if (!isNum(v)) return DASH;
    const n = Number(v);
    const s = Math.abs(n).toFixed(dp);
    const zero = Number(s) === 0;
    return (zero ? "" : n > 0 ? "+" : MINUS) + s + "%";
  },
};

const parts = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d).map((x) => [x.type, x.value]),
  );
  const mon = p.month.replace(".", "");
  return { day: p.day, MON: mon.toUpperCase(), Mon: mon[0].toUpperCase() + mon.slice(1).toLowerCase(), year: p.year, hm: p.hour + ":" + p.minute };
};
export const t = {
  // 4 DEC 22:57 IST
  stamp: (iso) => { const p = parts(iso); return p ? p.day + " " + p.MON + " " + p.hm + " IST" : DASH; },
  // 22:57
  clock: (iso) => { const p = parts(iso); return p ? p.hm : DASH; },
  // 4 Dec 22:57
  row: (iso) => { const p = parts(iso); return p ? p.day + " " + p.Mon + " " + p.hm : DASH; },
  // 22:52 IST on 4 Dec 2026
  prose: (iso) => { const p = parts(iso); return p ? p.hm + " IST on " + p.day + " " + p.Mon + " " + p.year : DASH; },
  // 20:14 IST · 5 DEC 2026
  asOf: (iso) => { const p = parts(iso); return p ? p.hm + " IST · " + p.day + " " + p.MON + " " + p.year : DASH; },
  day: (iso) => { const p = parts(iso); return p ? { day: p.day, MON: p.MON, year: p.year } : null; },
};
const ms = (iso) => Date.parse(iso);

/* ───────── Loading ───────── */

const OFF_MARKET = "delisting,redeemable,closed";

// Everything the page shows, read once. Per-agent reads degrade to empty on their own failure.
export async function loadMarket() {
  const [listed, shelf, ipos, ipoListed, delistLog, navLog, last] = await Promise.all([
    get("/agents?status=listed"),
    get("/agents?status=" + OFF_MARKET).catch(() => ({ data: [] })),
    get("/ipos").catch(() => ({ data: [] })),
    get("/ipos?status=listed").catch(() => ({ data: [] })),
    get("/events?after=0&types=delisting&limit=200").catch(() => null),
    get("/events?types=nav&limit=200").catch(() => null),
    get("/events?limit=1").catch(() => null),
  ]);
  const agents = [...listed.data, ...shelf.data];
  const per = await Promise.all(
    agents.map(async (a) => {
      const [tr, ch] = await Promise.all([
        get("/agents/" + a.name + "/trades?limit=50").then((r) => dedupeFills(r.data), () => []),
        get("/agents/" + a.name + "/charter").then((r) => r.data, () => null),
      ]);
      return [a.name, tr, ch];
    }),
  );
  const state = {
    asOf: listed.asOf,
    listed: listed.data,
    shelf: shelf.data,
    ipos: ipos.data ?? [],
    clearing: Object.fromEntries((ipoListed.data ?? []).map((i) => [i.agent, i.result?.finalPriceUsd ?? i.clearingPriceUsd])),
    trades: Object.fromEntries(per.map(([n, tr]) => [n, tr])),
    charters: Object.fromEntries(per.map(([n, , c]) => [n, c])),
    delistLog: {},
    navLog: {},
    last: last?.data?.last ?? null,
  };
  for (const e of delistLog?.data?.events ?? []) (state.delistLog[e.agent] ??= []).push(e);
  for (const e of navLog?.data?.events ?? []) (state.navLog[e.agent] ??= []).push(e);
  return state;
}

export const agentBy = (state, name) => state.listed.find((a) => a.name === name) ?? state.shelf.find((a) => a.name === name) ?? null;

/* ───────── Charter lines and rules ───────── */

// Which charter line a refusal code breaks, matched against the charter's own words.
const RULE_OF = {
  over_limit: /settle at once/i,
  daily_limit: /a day/i,
  asset_not_allowed: /may hold only/i,
  not_allowed_target: /may hold only/i,
  weight_cap: /of the portfolio/i,
  price_out_of_band: /reporter's price/i,
  price_stale: /reporter's price/i,
  agent_halted: /delisted if nav/i,
};
export function brokenRule(state, agent, code) {
  const lines = state.charters[agent]?.plain ?? [];
  const re = RULE_OF[code];
  const i = re ? lines.findIndex((l) => re.test(l)) : -1;
  return i >= 0 ? { index: i, text: lines[i] } : null;
}

/* ───────── Trades ───────── */

const isFill = (tr) => tr.status === "filled" || tr.status === "approved";
// Attempts made before an agent listed carry no quantity; they are not market events.
const marketTrade = (tr, a) => Number(tr.quantity) > 0 && (!a?.listedAt || ms(tr.time) >= ms(a.listedAt));

export function allTrades(state) {
  const seen = new Set();
  const out = [];
  for (const [name, list] of Object.entries(state.trades)) {
    const a = agentBy(state, name);
    for (const tr of list) {
      if (seen.has(tr.id) || !marketTrade(tr, a)) continue;
      seen.add(tr.id);
      out.push(tr);
    }
  }
  return out.sort((x, y) => ms(y.time) - ms(x.time));
}

export const tradeVerb = (tr) => (tr.side === "sell" ? "sold" : "bought");
// "sold 11.3303 tCOIN for 998.16 USDC at 88.10"
export const fillWords = (tr) => tradeVerb(tr) + " " + f.qty(tr.quantity) + " " + tr.symbol + " for " + f.amount(tr.notionalUsd) + " USDC at " + f.usd(tr.fillPriceUsd);
// "Tried to buy 1,500.00 USDC of tNVDA."
export const triedWords = (tr) => (/^Tried\s/.test(tr.reason ?? "") ? tr.reason.trim() : "Tried to " + tr.side + " " + f.usd(tr.notionalUsd) + " USDC of " + tr.symbol + ".");
export const revertName = (revert) => (/^(\w+)/.exec(String(revert ?? "")) || [""])[0];
// Addresses shortened, everything else as the chain returned it.
export const revertShort = (revert) => String(revert ?? "").replace(/0x[0-9a-fA-F]{40}/g, (a) => a.slice(0, 6) + "\u2026" + a.slice(-4));
export const hasRationale = (tr) => Boolean(tr?.reason) && !/^(Bought|Sold|Tried)\s/.test(tr.reason.trim());

/* ───────── Delistings ───────── */

// The delisting's real steps, oldest first: trigger, halted refusals, the guardian's sale, the redemption
// opening, each holder paid (cumulative totals as the delisting events reported them) and the name removed.
export function delistRecord(state, agent) {
  const d = agent.delisting;
  if (!d) return null;
  const trades = (state.trades[agent.name] ?? []).slice().sort((x, y) => ms(x.time) - ms(y.time));
  const settledAt = d.liquidation?.settledAt ? ms(d.liquidation.settledAt) : Infinity;
  const navAtTrigger = (/fell to ([\d.]+) USDC/.exec(d.message ?? "") || [])[1] ?? null;
  const halted = trades.filter((tr) => tr.status === "refused" && tr.refusal?.code === "agent_halted" && ms(tr.time) >= ms(d.triggeredAt));
  const sales = trades.filter((tr) => tr.path === "liquidation" && isFill(tr));
  const log = (state.delistLog[agent.name] ?? []).slice().sort((x, y) => x.seq - y.seq);
  const payouts = [];
  let paid = 0, opened = null;
  for (const e of log) {
    const r = e.data?.redemption;
    if (!r) continue;
    if (opened === null) opened = { time: e.time, perShare: r.payoutPerShareUsd };
    if (Number(r.paidUsd) > paid + 1e-9) {
      paid = Number(r.paidUsd);
      payouts.push({ time: e.time, paidUsd: r.paidUsd, holdersPaid: r.holdersPaid, perShare: r.payoutPerShareUsd });
    }
  }
  const r = d.redemption ?? null;
  // Without the event log the final totals are still real; they just carry no per-holder times.
  if (!payouts.length && r && Number(r.paidUsd) > 0) payouts.push({ time: null, paidUsd: r.paidUsd, holdersPaid: r.holdersPaid, perShare: r.payoutPerShareUsd });
  const closed = agent.status === "closed" || (r && Number(r.remainingShares) < 1e-6 && Number(r.paidUsd) > 0);
  return {
    agent, d, label: labelOf(agent), navAtTrigger, halted, sales, payouts, opened, closed,
    perShare: r?.payoutPerShareUsd ?? opened?.perShare ?? null,
    paidUsd: r?.paidUsd ?? null, holdersPaid: r?.holdersPaid ?? 0,
    nameRemovedAt: d.nameRemovedAt ?? null, replacement: d.replacement ?? null,
  };
}

/* ───────── Shots: one real event each ───────── */

const LIMIT = new Set(["over_limit", "daily_limit", "weight_cap"]);
const ASSET = new Set(["asset_not_allowed", "not_allowed_target"]);
export const chapterOfCode = (code) => (LIMIT.has(code) ? 1 : ASSET.has(code) ? 2 : code === "agent_halted" ? 3 : null);

// The nav event that followed a settled trade (and the one before it), when the API still holds them.
function navAround(state, tr) {
  const log = state.navLog[tr.agent] ?? [];
  const at = ms(tr.time);
  let before = null, after = null;
  for (const e of log) {
    const tm = ms(e.time);
    if (tm <= at) before = e;
    else if (!after && tm - at <= 10 * 60 * 1000) after = e;
  }
  const pick = (e) => e && { time: e.time, navPerShareUsd: e.data?.nav?.navPerShareUsd ?? null, navUsd: e.data?.nav?.navUsd ?? null, sharePriceUsd: e.data?.sharePriceUsd ?? null, premiumPct: e.data?.premiumPct ?? null, returnPct: e.data?.returnPct ?? null, alphaPct: e.data?.alphaPct ?? null };
  return { before: pick(before), after: pick(after) };
}

export function settledShot(state, tr, { live = false } = {}) {
  const label = labelOf(tr.agent);
  const charter = state.charters[tr.agent];
  const { before, after } = live ? { before: null, after: null } : navAround(state, tr);
  return {
    kind: "settled", chapter: 0, agent: tr.agent, label, time: tr.time, live, trade: tr,
    navBefore: before, navAfter: after,
    scale: packetScale(tr.notionalUsd, charter?.autoLimitUsd),
    sub: label + " " + tradeVerb(tr) + " " + f.qty(tr.quantity) + " " + tr.symbol,
    sentence: label + " " + fillWords(tr) + ". It passed its charter and settled on-chain." +
      (after?.navPerShareUsd != null ? " NAV per share moved to " + f.px(after.navPerShareUsd) + "." : ""),
  };
}

export function refusalShot(state, tr, { live = false, chapter = null } = {}) {
  const label = labelOf(tr.agent);
  const r = tr.refusal ?? {};
  const charter = state.charters[tr.agent];
  const reason = (r.message ?? "").trim();
  const lower = reason ? reason[0].toLowerCase() + reason.slice(1) : "";
  return {
    kind: "refusal", chapter: chapter ?? chapterOfCode(r.code), agent: tr.agent, label, time: tr.time, live, trade: tr,
    code: r.code, reason, revert: r.revert ?? "", rule: brokenRule(state, tr.agent, r.code),
    scale: packetScale(tr.notionalUsd, charter?.autoLimitUsd),
    sub: r.code === "asset_not_allowed" || r.code === "not_allowed_target" ? revertName(r.revert) + " (" + tr.symbol + ")" : revertShort(r.revert),
    sentence: label + " " + triedWords(tr).replace(/^Tried/, "tried").replace(/\.$/, "") + " \u2014 refused on-chain: " + lower.replace(/\.$/, "") + " (" + revertName(r.revert) + ").",
  };
}

// Packet area grows with the trade's size against the agent's automatic limit.
function packetScale(notional, limit) {
  const n = Number(notional), l = Number(limit);
  if (!(n > 0) || !(l > 0)) return 1;
  return Math.min(1.6, Math.max(0.55, Math.sqrt(n / l)));
}

// Chapter 04: the delisting as it happened, one beat per real step.
export function delistShot(state, agent, { live = false, step = null } = {}) {
  const rec = delistRecord(state, agent);
  if (!rec) return null;
  const { d, label } = rec;
  const beats = [];
  if (!step || step === "triggered") {
    beats.push({
      kind: "halt", time: d.triggeredAt,
      sentence: label + "'s NAV per share fell to " + (rec.navAtTrigger ? rec.navAtTrigger + " USDC" : "below its floor") + ", below its charter's floor. It was delisted and its share pool halted.",
    });
  }
  if (!step) {
    const tr = rec.halted.find((x) => !d.liquidation?.settledAt || ms(x.time) <= ms(d.liquidation.settledAt));
    if (tr) {
      const s = refusalShot(state, tr, { chapter: 3 });
      beats.push({ kind: "haltRefusal", time: tr.time, trade: tr, reason: s.reason, revert: s.revert, rule: s.rule, scale: s.scale, sentence: s.sentence });
    }
  }
  if (!step || step === "settled") {
    for (const tr of rec.sales) {
      beats.push({ kind: "guardian", time: tr.time, trade: tr, sentence: label + "'s guardian sold " + f.qty(tr.quantity) + " " + tr.symbol + " for " + f.amount(tr.notionalUsd) + " USDC, its whole " + tr.symbol + " balance." });
    }
  }
  if ((!step || step === "redeemed" || step === "update") && rec.payouts.length) {
    beats.push({
      kind: "payout", time: rec.opened?.time ?? rec.payouts[0].time, payouts: rec.payouts, perShare: rec.perShare, nameRemovedAt: rec.nameRemovedAt,
      sentence: "Holders redeem " + label + "'s shares at " + f.px(rec.perShare) + " USDC each, paid from its treasury.",
    });
  }
  if (step === "removed") beats.push({ kind: "removed", time: rec.nameRemovedAt, sentence: label + ".vouchmarket.eth was removed from ENS" + (rec.replacement ? "; " + labelOf(rec.replacement) + " replaced it." : ".") });
  if (!beats.length) return null;
  const last = rec.payouts.at(-1);
  return {
    kind: "delist", chapter: 3, agent: agent.name, label, time: beats[0].time, live, beats, rec,
    sub: label + (last ? " \u00b7 " + f.usd(last.paidUsd) + " USDC to " + last.holdersPaid + " holder" + (last.holdersPaid === 1 ? "" : "s") : " \u00b7 delisted"),
  };
}

// Circuit's four chapters, each a list of real shots, newest first, taking turns between agents.
export function buildChapters(state) {
  // Chapters 01 to 03 play on the bodies in the field now: the listed agents. The delisted agent's own
  // story, its halted refusal included, is chapter 04.
  const listed = new Set(state.listed.map((a) => a.name));
  const trades = allTrades(state).filter((tr) => listed.has(tr.agent));
  const fills = trades.filter((tr) => isFill(tr) && tr.path !== "liquidation");
  const refused = trades.filter((tr) => tr.status === "refused" && tr.refusal);
  const roundRobin = (list) => {
    const by = new Map();
    for (const x of list) (by.get(x.agent) ?? by.set(x.agent, []).get(x.agent)).push(x);
    const queues = [...by.values()];
    const out = [];
    for (let i = 0; out.length < list.length; i++) for (const q of queues) if (q[i]) out.push(q[i]);
    return out;
  };
  return [
    roundRobin(fills).slice(0, 10).map((tr) => settledShot(state, tr)),
    roundRobin(refused.filter((tr) => LIMIT.has(tr.refusal.code))).slice(0, 8).map((tr) => refusalShot(state, tr, { chapter: 1 })),
    roundRobin(refused.filter((tr) => ASSET.has(tr.refusal.code))).slice(0, 8).map((tr) => refusalShot(state, tr, { chapter: 2 })),
    state.shelf.filter((a) => a.delisting).map((a) => delistShot(state, a)).filter(Boolean),
  ];
}

/* ───────── The tape: the latest real events, newest first ───────── */

export function tapeEntries(state, { max = 16 } = {}) {
  const out = [];
  for (const tr of allTrades(state)) {
    const label = labelOf(tr.agent);
    if (tr.status === "refused" && tr.refusal) {
      out.push({ key: tr.id, time: tr.time, pill: "REVERT", tone: "revert", agent: label, text: f.usd(tr.notionalUsd) + " USDC " + tr.symbol + " \u00b7 " + revertShort(tr.refusal.revert) });
    } else if (isFill(tr)) {
      const guardian = tr.path === "liquidation";
      out.push({ key: tr.id, time: tr.time, pill: guardian ? "GUARDIAN" : "SETTLED", tone: "settled", agent: label, text: fillWords(tr).replace(/ at [\d,.]+$/, guardian ? "" : "$&") });
    }
  }
  for (const a of state.shelf) {
    const rec = delistRecord(state, a);
    if (!rec) continue;
    out.push({ key: a.name + ":triggered", time: rec.d.triggeredAt, pill: "DELISTED", tone: "revert", agent: rec.label, text: (rec.navAtTrigger ? "NAV fell to " + rec.navAtTrigger + " USDC" : "NAV fell below its floor") + " \u00b7 pool halted" });
    const n = rec.payouts.length;
    rec.payouts.forEach((p, i) => {
      if (!p.time) return;
      const final = rec.closed && i === n - 1;
      out.push({
        key: a.name + ":paid:" + p.holdersPaid, time: p.time, pill: "PAYOUT " + p.holdersPaid + (rec.closed ? "/" + rec.holdersPaid : ""), tone: "payout", agent: rec.label,
        text: final ? f.usd(p.paidUsd) + " USDC paid to " + p.holdersPaid + " holders at " + f.px(p.perShare) + "/sh" : f.usd(p.paidUsd) + " USDC paid in total",
      });
    });
    if (rec.nameRemovedAt) out.push({ key: a.name + ":removed", time: rec.nameRemovedAt, pill: "ENS", tone: "payout", agent: rec.label, text: "name removed" + (rec.replacement ? " \u00b7 " + labelOf(rec.replacement) + " replaced it" : "") });
  }
  return out.sort((x, y) => ms(y.time) - ms(x.time)).slice(0, max);
}
