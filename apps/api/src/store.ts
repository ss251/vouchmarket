import type {
  Agent,
  AgentHistory,
  AgentName,
  AgentSummary,
  Approval,
  AsOf,
  Bid,
  Fleet,
  Health,
  HistoryRange,
  Ipo,
  Market,
  Portfolio,
  Price,
  PriceHistory,
  Signal,
  Trade,
  TreasuryRefusal,
} from "@agentic-markets/api-types";

/**
 * What the server reads. The indexer implements it (or fills the in-memory store below); the server
 * holds no data of its own. Lists come back in any order: the server sorts, filters and pages them.
 * A method returns `null` for a thing that does not exist, which the server answers with 404.
 */
export interface MarketStore {
  /** The Sepolia block the data was read at, and whether it is a last good copy. */
  asOf(): Promise<AsOf>;
  health(): Promise<Health>;
  /** `null` until the market has been indexed once; the server answers 503. */
  market(): Promise<Market | null>;
  agents(): Promise<AgentSummary[]>;
  /** The agent page by full name; holdings, charter, ENS and delisting routes are read from it. */
  agent(name: AgentName): Promise<Agent | null>;
  trades(name: AgentName): Promise<Trade[]>;
  /** Calls the agent's treasury refused, in any order. */
  refusals(name: AgentName): Promise<TreasuryRefusal[]>;
  history(name: AgentName, range: HistoryRange): Promise<AgentHistory>;
  ipos(): Promise<Ipo[]>;
  ipo(name: AgentName): Promise<Ipo | null>;
  bids(name: AgentName): Promise<Bid[]>;
  approvals(): Promise<Approval[]>;
  approval(id: string): Promise<Approval | null>;
  prices(): Promise<Price[]>;
  /** `symbol` is matched case-insensitively. */
  price(symbol: string): Promise<Price | null>;
  priceHistory(symbol: string, range: HistoryRange): Promise<PriceHistory | null>;
  signals(): Promise<Signal[]>;
  fleet(): Promise<Fleet | null>;
  /** An address with nothing returns empty lists, never null. `address` is checksummed. */
  portfolio(address: string): Promise<Portfolio>;
}

/** The agent page without the fields only the page carries. */
export function summarize(agent: Agent): AgentSummary {
  return {
    name: agent.name,
    label: agent.label,
    version: agent.version,
    status: agent.status,
    strategy: { id: agent.strategy.id, summary: agent.strategy.summary },
    listedAt: agent.listedAt,
    ipoPriceUsd: agent.ipoPriceUsd,
    sharePriceUsd: agent.sharePriceUsd,
    navPerShareUsd: agent.nav?.navPerShareUsd ?? null,
    premiumPct: agent.premiumPct,
    navUsd: agent.nav?.navUsd ?? null,
    returnPct: agent.returnPct,
    spyReturnPct: agent.spyReturnPct,
    alphaPct: agent.alphaPct,
    lastTrade: agent.lastTrade,
    delisting: agent.delisting,
  };
}

const keyOf = (name: string, part: string) => name + "|" + part;

/** An in-memory store the indexer fills through its setters; it starts empty and not ready. */
export class MemoryMarketStore implements MarketStore {
  private asOfValue: AsOf = { block: 0, time: "1970-01-01T00:00:00Z", stale: true };
  private healthValue: Health = { ok: false, block: 0, sources: { sepolia: "down", priceFeed: "down", polymarket: "down" } };
  private marketValue: Market | null = null;
  private fleetValue: Fleet | null = null;
  private readonly agentMap = new Map<string, Agent>();
  private readonly tradeMap = new Map<string, Trade[]>();
  private readonly refusalMap = new Map<string, TreasuryRefusal[]>();
  private readonly historyMap = new Map<string, AgentHistory>();
  private readonly ipoMap = new Map<string, Ipo>();
  private readonly bidMap = new Map<string, Bid[]>();
  private readonly approvalMap = new Map<string, Approval>();
  private readonly priceMap = new Map<string, Price>();
  private readonly priceHistoryMap = new Map<string, PriceHistory>();
  private signalList: Signal[] = [];
  private readonly portfolioMap = new Map<string, Portfolio>();
  private portfolioReader: ((address: string) => Promise<Portfolio | null>) | null = null;

  setAsOf(value: AsOf): void {
    this.asOfValue = value;
  }
  /** The chain could not be read: keep the last good data and say so. */
  markStale(): void {
    this.asOfValue = { ...this.asOfValue, stale: true };
    this.healthValue = { ...this.healthValue, ok: false, sources: { ...this.healthValue.sources, sepolia: "down" } };
  }
  /** Sets the indexer's view; a source it leaves out keeps the state its own reader last set. */
  setHealth(value: Omit<Health, "sources"> & { sources: Partial<Health["sources"]> }): void {
    this.healthValue = { ...value, sources: { ...this.healthValue.sources, ...value.sources } };
  }
  setSourceState(source: keyof Health["sources"], state: Health["sources"][keyof Health["sources"]]): void {
    this.healthValue = { ...this.healthValue, sources: { ...this.healthValue.sources, [source]: state } };
  }
  setMarket(value: Market | null): void {
    this.marketValue = value;
  }
  setFleet(value: Fleet | null): void {
    this.fleetValue = value;
  }
  upsertAgent(agent: Agent): void {
    this.agentMap.set(agent.name, agent);
  }
  removeAgent(name: AgentName): void {
    this.agentMap.delete(name);
  }
  setTrades(name: AgentName, trades: Trade[]): void {
    this.tradeMap.set(name, trades);
  }
  setRefusals(name: AgentName, refusals: TreasuryRefusal[]): void {
    this.refusalMap.set(name, refusals);
  }
  setHistory(name: AgentName, history: AgentHistory): void {
    this.historyMap.set(keyOf(name, history.range), history);
  }
  upsertIpo(ipo: Ipo): void {
    this.ipoMap.set(ipo.agent, ipo);
  }
  setBids(name: AgentName, bids: Bid[]): void {
    this.bidMap.set(name, bids);
  }
  upsertApproval(approval: Approval): void {
    this.approvalMap.set(approval.id, approval);
  }
  upsertPrice(price: Price): void {
    this.priceMap.set(price.symbol.toLowerCase(), price);
  }
  setPriceHistory(symbol: string, range: HistoryRange, history: PriceHistory): void {
    this.priceHistoryMap.set(keyOf(symbol.toLowerCase(), range), history);
  }
  setSignals(signals: Signal[]): void {
    this.signalList = signals;
  }
  /** Reads the portfolio of an address no one stored; the indexer reads the chain for it. */
  setPortfolioReader(read: (address: string) => Promise<Portfolio | null>): void {
    this.portfolioReader = read;
  }

  setPortfolio(portfolio: Portfolio): void {
    this.portfolioMap.set(portfolio.address, portfolio);
  }

  async asOf(): Promise<AsOf> {
    return this.asOfValue;
  }
  async health(): Promise<Health> {
    return this.healthValue;
  }
  async market(): Promise<Market | null> {
    return this.marketValue;
  }
  async agents(): Promise<AgentSummary[]> {
    return [...this.agentMap.values()].map(summarize);
  }
  async agent(name: AgentName): Promise<Agent | null> {
    return this.agentMap.get(name) ?? null;
  }
  async trades(name: AgentName): Promise<Trade[]> {
    return this.tradeMap.get(name) ?? [];
  }
  async refusals(name: AgentName): Promise<TreasuryRefusal[]> {
    return this.refusalMap.get(name) ?? [];
  }
  async history(name: AgentName, range: HistoryRange): Promise<AgentHistory> {
    return this.historyMap.get(keyOf(name, range)) ?? { range, points: [] };
  }
  async ipos(): Promise<Ipo[]> {
    return [...this.ipoMap.values()];
  }
  async ipo(name: AgentName): Promise<Ipo | null> {
    return this.ipoMap.get(name) ?? null;
  }
  async bids(name: AgentName): Promise<Bid[]> {
    return this.bidMap.get(name) ?? [];
  }
  async approvals(): Promise<Approval[]> {
    return [...this.approvalMap.values()];
  }
  async approval(id: string): Promise<Approval | null> {
    return this.approvalMap.get(id) ?? null;
  }
  async prices(): Promise<Price[]> {
    return [...this.priceMap.values()];
  }
  async price(symbol: string): Promise<Price | null> {
    return this.priceMap.get(symbol.toLowerCase()) ?? null;
  }
  async priceHistory(symbol: string, range: HistoryRange): Promise<PriceHistory | null> {
    if (!this.priceMap.has(symbol.toLowerCase())) return null;
    return this.priceHistoryMap.get(keyOf(symbol.toLowerCase(), range)) ?? { points: [] };
  }
  async signals(): Promise<Signal[]> {
    return this.signalList;
  }
  async fleet(): Promise<Fleet | null> {
    return this.fleetValue;
  }
  async portfolio(address: string): Promise<Portfolio> {
    return this.portfolioMap.get(address) ?? (await this.portfolioReader?.(address)) ?? { address, usdcBalance: "0.000000", valueUsd: "0.000000", pnlUsd: "0.000000", positions: [], bids: [], approvals: [] };
  }
}
