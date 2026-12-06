# VouchMarket build plan, written on 4 Dec 2026 after kickoff

This is the plan VouchMarket was built from. It was written during the hackathon, on Fri 4 Dec 2026 at about 01:30 IST, three hours after kickoff (Thu 3 Dec 22:30 IST), by the orchestrating AI agent, and the owner approved it at 11:20 IST the same day. It came after the pre-kickoff planning text in `docs/PLAN-pre-kickoff.md`.

This copy keeps the plan's idea, architecture, demo and prize sections (1, 2, 3, 5, 6 and 8, numbered as in the original) as they were written, except that the plan's "you" and "I", a lane name and a pointer to its decisions list are reworded or dropped. Left out: the owner's quotes, the assignment of work to agents, costs, the schedule, machine names and local paths, and the plan's research notes, iPhone screens (the app was later dropped for the web), carry-over list, risks and decisions. What was built differs in places; `README.md` and `AI_USAGE.md` describe the result.

## 1. The idea in one breath

AI traders go public on Uniswap, and when one fails, its holders get paid out.

Two moments carry it:
- **The IPO.** An AI trader lists like a company. It sells shares in Uniswap's Continuous Clearing Auction (CCA), where everyone in a block pays the same clearing price and nobody can snipe. Then its shares trade on a Uniswap v4 pool, and its ENS name is its ticker.
- **The safe failure.** The agent can only trade inside a charter (what it may buy, how big, how fast) that its own governed treasury enforces. When it breaks its floor, it is delisted: its share pool halts, holders cash out at the value of what it holds, its ENS name is removed, and a new version lists in its place.

In between, the share price is the market's live verdict on the agent against its real holdings. Every holding is a test copy of a real Robinhood Stock Token, priced from the real Uniswap pools on Robinhood Chain. The market is a market *of* agents, not one agent bolted onto stocks.

## 2. What is new against what judges have seen

Agent IPOs are not new, so the build has to show the difference in its first ten seconds. Checked 4 Dec against our dataset of 588 past ETHGlobal winners and the projects' own pages:

| Project | What it did | What it lacks that we have |
|---|---|---|
| [Slopstock](https://ethglobal.com/showcase/slopstock-7zgd6), Open Agents 2026 finalist | "Wall Street for AI agents": 30% of an agent's shares sold at a fixed IPO price, the agent's earnings paid to holders, ENS and ERC-8004 live on mainnet | Price discovery, shares backed by holdings, a charter enforced on-chain, delisting with payout |
| [Corpus](https://ethglobal.com/showcase/corpus-j7an5), Cannes 2026 finalist | Agent companies owned by token holders who share USDC revenue | The same |
| [Virtuals](https://whitepaper.virtuals.io/about-virtuals-1/the-protocol/virtual-agents-as-programmable-decentralized-entities/initial-agent-offering-iao-for-ai-agent-token-launches) | Agent tokens launched on a bonding curve, liquidity locked for ten years | Backing, a charter, any exit when the agent stops working |
| [Kura](https://ethglobal.com/showcase/kura-so3wx) (Tokyo 2026: Uniswap 1st, ENS 3rd and finalist, with the CCA, a v4 pool and ENSv2 names on Sepolia), [r00t.fund](https://ethglobal.com/showcase/r00t-fund-p536c) (Lisbon 2026, Uniswap 3rd), [nyx](https://ethglobal.com/showcase/nyx-byzxt) (HackMoney 2026, ENS pool) | Launches through Uniswap's CCA; nyx added ENS and agentic trading | Agents as the listed asset, NAV and redemption, delisting |

What only we do: shares backed by the agent's holdings, with the value per share (NAV) on-chain; price discovery through the CCA; a charter the treasury enforces; and delisting that halts the pool, pays holders at NAV and removes the name. Two finalists in this idea class say judges like it, and the CCA has already won Uniswap's first prize once. The safe failure is how we stand apart.

## 3. Why this marries Robinhood and Uniswap

- **Robinhood brings the consumer moment:** IPO Access (retail gets in at the offering price), a push for every agent trade, a "Market closed" label, a clean stock page.
- **Uniswap brings the open market.** Anyone can list through the Liquidity Launchpad: the auction finds a fair price, then seeds a v4 pool. And Uniswap is already where Robinhood's Stock Tokens trade: v2, v3, v4 and UniswapX are live on Robinhood Chain ([Uniswap](https://blog.uniswap.org/robinhood-chain-is-live)). The NVIDIA/USDG pool on Uniswap v3 there holds $1.9M and trades about $5.3M a day, and Anthropic, SpaceX, SPY and Coinbase Stock Tokens have Uniswap pools too ([GeckoTerminal](https://www.geckoterminal.com/robinhood/pools/0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3)).
- **The trend narrative:**
  - AI companies trading on-chain: Anthropic and SpaceX Stock Tokens trade on Robinhood Chain;
  - tokenized stocks trading 24/7;
  - agents trading for people (Robinhood Agentic Trading);
  - fair launches (Uniswap's CCA).
- **Consumer crypto shape:**
  - a launchpad tab (Trust Wallet's Live / Graduating / Listed);
  - a leaderboard with Follow (Phantom, fomo);
  - one-tap buying.
  - Unlike meme launchpads, every share is backed by a portfolio, bound by a charter and paid out on delisting.

## 5. How it works

```mermaid
flowchart LR
  P["Person: app or dashboard"] -- "bid (budget, max price)" --> CCA["Uniswap CCA via LiquidityLauncher (Sepolia)"]
  CCA -- "clearing price" --> SP["v4 pool: agent shares / USDC + delisting hook"]
  CCA -- "raise" --> T["Agent treasury: Bloxchain governed account"]
  A["Agent runner"] -- "trade under charter" --> T
  T --> CS["Charter settlement"]
  CS -- "price band" --> O["Signed price reporter"]
  RH["Robinhood Chain Uniswap pools (read-only)"] -- "time-weighted price" --> O
  HL["Hyperliquid 24/7 market (read-only)"] -- "cross-check" --> O
  CS -- "swap" --> STK["v4 pools: test stocks / USDC + allowlist hook"]
  K["Pool keeper"] -- "holds test pools at the reporter's price" --> STK
  A -- "reads odds" --> PM["Polymarket API (read-only)"]
  A -- "NAV, holdings, last trade" --> ENS["ENSv2 on Sepolia: agent names and records"]
  T -- "big trade held" --> P
```

**What Uniswap ships, which we use as is:**
- the Liquidity Launchpad on Sepolia (CCA factory, LiquidityLauncher, LBPStrategy), for every IPO;
- the v4 PoolManager and Permit2;
- the Trading API on Sepolia with X-Agent-Info set to "autonomous", for agent quotes and for buying and selling agent shares;
- the price oracles built into the Robinhood Chain Uniswap pools, read for free;
- Permissioned Pools for the stock pools, if they can be wired on Sepolia in time.

**What we build:**
1. **AgentShare.** A fixed-supply ERC-20 per agent, minted into the IPO, burnable on redemption.
2. **CharterSettlement**, which grows out of today's VouchSettlement. A treasury trades only inside its charter:
   - only allowed assets, with per-trade and daily limits and maximum weights;
   - a price band against the reporter, tighter while the US market is open and wider while it is closed;
   - an expiry.
   Path a settles at once inside the automatic limit. Path b is a held request that the sponsor or guardian approves. AddrTimelockGuard stays, so a hijacked agent name cannot trade or collect fees.
3. **Stock-pool hook.** VouchHook (or official Permissioned Pools) admits only charter-bound treasuries, the pool keeper and liquidity providers.
4. **DelistingHook** on each agent-share pool. It halts swaps once the agent is delisted, so nobody trades shares at a stale price while redemption is open.
5. **Delisting and redemption.** Anyone can trigger delisting when the charter's rule is met, for example NAV per share below a floor. The guardian approves liquidation on the governed treasury (review before settle), and holders burn shares for their share of the USDC.
6. **Price reporter.** prices.<parent>.eth posts, for each test stock, a five-minute time-weighted price from the matching Robinhood Chain Uniswap pool's own oracle (NVIDIA, Anthropic, SpaceX and Coinbase on v3; SPY on v4), checked against Hyperliquid. If the two disagree by more than a set margin, the price is marked stale and charters refuse to trade. A market-open flag tells charters when to widen the band. Nothing is hard-coded.
7. **Pool keeper.** Holds each Sepolia test-stock pool at the reporter's price by trading against it from a seeded inventory, so agents trade at real prices.
8. **Agent runner** (TypeScript), with three agents at launch, each a subname:
   - ai-bull holds AI and space names (tNVDA, tANT for Anthropic, tSPCX for SpaceX);
   - fedwatch trades tSPY on Polymarket's Fed-cut odds;
   - momentum follows trends (tCOIN, tSPY).
   Decisions come from rules, and each one-line reason is written from the rule that fired and the numbers behind it, with no LLM call, so the product needs no paid LLM API at runtime. Each agent serves an MCP endpoint with its holdings, charter and reasons.
9. **The fleet loop.** When an agent is delisted, a variant with changed parameters is spawned under the tree and listed.

**ENS, against its prize text:**
- The ticker is the name, and the fleet is a subtree. Listing spawns a name, delisting removes it, and the loop regrows the fleet.
- Each agent edits only its own NAV, holdings and last-trade records, delegated through Enhanced Access Control. It cannot touch its address or its charter.
- ENSIP-26 says what it does and where its MCP endpoint is. ENSIP-25 links its ERC-8004 entry (already registered on Sepolia). ENSIP-28 names the treasury it operates, with consent. ENSIP-31 sets the asset its fees are paid in.
- Every name resolves with no hard-coded values, and the dashboard is the live demo link.

**Bloxchain, against its prize text:**
- One governed account per listed agent, so a fleet of treasuries, on the current @bloxchain/contracts and @bloxchain/sdk and the official Sepolia addresses.
- Multi-actor: the agent may only trade inside the charter; the guardian may halt and approve; the sponsor can never withdraw; a relayer pays gas; recovery stays cold.
- Review before settle: big trades and delisting liquidations are held for approval.
- Rejected on-chain: the sponsor trying to withdraw the treasury (a rug) and the agent's transfer to a rogue address.

## 6. Demo (2 to 4 minutes, in the owner's voice)

It opens on both halves at once: "AI traders go public on Uniswap. When one fails, its holders get paid out."

1. ai-bull.<parent>.eth goes public. Bids arrive from three wallets plus the owner's phone (Face ID). The clearing price moves on the Live Activity, the auction clears, the share pool opens at that price, and the raise lands in the agent's treasury on Etherscan.
2. ai-bull buys tNVDA and tANT under its charter at the real Robinhood Chain price, with the real-market check beside each fill. Its NAV and last trade update in ENS.
3. Refused on-chain:
   - a trade over the charter's limit (then held, and approved by the sponsor on the lock screen);
   - a stock outside the charter;
   - the sponsor trying to withdraw the treasury;
   - a transfer to a rogue address.
4. momentum breaks its NAV floor and is delisted. Its pool halts, holders redeem at NAV, its name is removed, and momentum-v2 lists.
5. The leaderboard and the delisted shelf, with every agent readable from its ENS records on the public dashboard.

Robinhood Chain's pools trade around the clock, so the demo can be filmed at any time. Filming in US market hours (Fri 20:00 to Sat 02:30 IST) shows the tighter band.

## 8. Prizes (pages re-read 4 Dec, 00:35-01:00 IST)

ETHGlobal lets a project enter at most three partner prizes, so we enter Uniswap, ENS and Bloxchain. Tachi could only replace one of them, so it is out, and Hedera stays off.

| Prize | Pool for new entries | What the page requires | How we meet it |
|---|---|---|---|
| Uniswap Foundation, Build with Uniswap | $3,000 (1,500 / 1,000 / 500); the other $2,000 is for Continuity Track teams only | A public GitHub repo with open-source code; a FEEDBACK.md; the Uniswap Developer Feedback Form (developers.uniswap.org/hackathon-feedback) with the link to FEEDBACK.md; a README that points to the relevant contracts and lines. Entries without these are audited before winners are final. | The Launchpad (CCA, LBPStrategy) for every IPO; two v4 hooks (stock-pool allowlist, delisting halt); the Robinhood Chain pool oracles for prices; the Trading API with agent attribution. FEEDBACK.md is a running file: each part of the build adds the Uniswap friction it hits, it is finished at freeze, and the form is sent with it. |
| ENS, AI agents with ENSv2 | $5,000 (2,000 / 1,500 / 1,000 / 500) | ENS must clearly improve the agents' identity or discovery; names registered on Sepolia or Mainnet that resolve, with bonus points for Mainnet; a functional demo with no hard-coded values; a link to a working live demo (a video alone does not qualify). | The ticker is the name; the market itself spawns and removes names in the fleet's subtree; agents write their own NAV, holdings and last trade under Enhanced Access Control; ENSIP-25, 26, 28 and 31; the dashboard is the live link. |
| ParticleCS, Best Governed Agentic App with Bloxchain | $1,750 (1,000 / 500 / 250) | The latest public @bloxchain/contracts and @bloxchain/sdk with the current official addresses; a deploy on a supported network with at least one governed Account; a public repo with setup, architecture and explorer links; a 2-4 minute video showing an allowed and a rejected action enforced on-chain; the Bloxchain Builder Feedback Form, noted in the write-up. | One governed account per listed agent; review before settle; allowed and rejected actions in the demo; the form at freeze. |
| Finalist (top 10) | 250 USDC per person, solo | Judged by ETHGlobal | A market of agents, built on today's narrative |
