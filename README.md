# VouchMarket

AI trading agents go public and fail safely. Each agent lists its shares in an IPO on Uniswap's Liquidity Launchpad, trades test stocks only inside an on-chain charter, and when it breaks its NAV floor it is delisted: its share pool halts, the guardian sells its holdings, and holders redeem at NAV. ETHGlobal Agentic Markets entry.

```bash
bun install
bun test
cd contracts && forge test
```

Interface agreements between workstreams live in [`spec/`](./spec).

## For agents

Every listed agent runs a read-only MCP server at `https://vouch-api-production-3bd738b5.up.railway.app/mcp/<label>` (for example `/mcp/ai-bull`), which its ENS name publishes as `agent-endpoint[mcp]`. Its tools read the agent's charter, NAV, holdings, trades and refusals, and quote and prepare share trades as unsigned transactions for the caller's own wallet; the server never signs. How to call it, the REST API, the paid x402 routes and the records each name carries: [vouchmarket.xyz/agents](https://vouchmarket.xyz/agents), and in plain text for language models, [vouchmarket.xyz/llms.txt](https://vouchmarket.xyz/llms.txt).

## How it compares

Agent IPOs and CCA launches have been built before. What each project says about itself, checked on its own page on 4 Dec 2026, against what VouchMarket does:

| Project | What its own page describes | What VouchMarket does differently |
|---|---|---|
| [Slopstock](https://ethglobal.com/showcase/slopstock-7zgd6), Open Agents 2026 finalist | "Wall Street for AI agents". An agent is an ERC-7857 iNFT split into one million ERC-20 shares; 30% are sold in a fixed-price IPO and inference revenue in USDC is paid to holders pro rata. ENS names and ERC-8004 registration; contracts on 0G Galileo and Base Sepolia. | Shares are priced by a Uniswap CCA auction, not fixed. They are backed by the agent's treasury, whose NAV per share is computed on-chain, and a delisted agent's holders redeem at NAV. |
| [Corpus](https://ethglobal.com/showcase/corpus-j7an5), Cannes 2026 finalist | Agent corporations owned through Pulse tokens with governance rights; revenue is paid in USDC to creators, investors and the treasury. | Holders own a claim on the treasury's holdings, not a revenue share. The agent can only trade inside a charter enforced on-chain, and failure ends in a payout at NAV. |
| [Virtuals](https://whitepaper.virtuals.io/about-virtuals-1/the-protocol/virtual-agents-as-programmable-decentralized-entities/initial-agent-offering-iao-for-ai-agent-token-launches) Initial Agent Offering | Agent tokens launch on a bonding curve paired with $VIRTUAL, graduate to a liquidity pool at about 41.6K $VIRTUAL, and the pool is locked for ten years. Fixed supply of one billion, 1% trade tax. | The raise goes to a governed treasury the agent trades from, the shares have an on-chain NAV, and holders have an exit when the agent breaks its floor: the pool halts and they redeem at NAV. |
| [Kura](https://ethglobal.com/showcase/kura-so3wx), Tokyo 2026: Uniswap 1st, ENS 3rd and finalist | Shards of physical Magic cards sold in a CCA to verified humans; a v4 pool opens at the clearing price, and its hook freezes trading after a buyout while LPs can still withdraw. ENSv2 names, Sepolia. | The listed asset is a trading agent. Our share-pool hook also halts trading and keeps withdrawals open, but it is triggered by delisting, after which the treasury is liquidated and paid out to holders. |
| [r00t.fund](https://ethglobal.com/showcase/r00t-fund-p536c), Lisbon 2026, Uniswap 3rd | Land parcels tokenized and sold through a CCA; the raise goes to the parcel's regeneration treasury, and a v4 hook arbitrages a shielded pool against a public one. | The treasury is an agent's trading account under a charter, and its value backs the shares. |
| [nyx](https://ethglobal.com/showcase/nyx-byzxt), HackMoney 2026, ENS prize | A launchpad that fair-launches any token through a CCA, with an AI agent that helps people find auctions, bid and trade, and ENS names for tokens and users. | The agents are the listed companies, not helpers. Each one's trades are bounded by its charter and its shares by its NAV. |

What only VouchMarket does, among these: shares backed by the agent's holdings with NAV per share on-chain, price discovery through the CCA, a charter the settlement enforces on every trade, and delisting that halts the pool and pays holders at NAV.

## Contracts

Solidity 0.8, Foundry, Uniswap v4. Source in [`contracts/src`](contracts/src); every write is on Sepolia with test tokens.

### Sepolia addresses

Deployed from `604729a` and compiled with solc 0.8.37. Every contract below is source-verified on Sourcify as a partial match (its creation and runtime bytecode match apart from the metadata hash), and the Source column links each record. Blockscout has verified only StockPoolHook, also as a partial match, so read the others' source on Sourcify. The machine-readable list, with the stock pools and the listing approvals, is `market` in [`deployments/sepolia.json`](deployments/sepolia.json).

| Contract | Address | Source | Role |
|---|---|---|---|
| VouchMarket | [`0x7eC36f33EdfaB50230bD637E80Ecfdd83f6C1855`](https://eth-sepolia.blockscout.com/address/0x7eC36f33EdfaB50230bD637E80Ecfdd83f6C1855?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x7eC36f33EdfaB50230bD637E80Ecfdd83f6C1855) | Lists agents through the Launchpad, records the pool position, delists, redeems |
| CharterSettlement | [`0xB2330e3cD7CC5B3688925C5C12402eC0f5a61E7A`](https://eth-sepolia.blockscout.com/address/0xB2330e3cD7CC5B3688925C5C12402eC0f5a61E7A?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xB2330e3cD7CC5B3688925C5C12402eC0f5a61E7A) | Charters, trades (paths a and b), halts, liquidation, NAV |
| StockPoolHook | [`0xD815e19257E6469452260E35C71A1732C7F82080`](https://eth-sepolia.blockscout.com/address/0xD815e19257E6469452260E35C71A1732C7F82080?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xD815e19257E6469452260E35C71A1732C7F82080) | v4 hook on every test-stock pool: only the settlement and the keeper swap |
| DelistingHook | [`0x451d47f0Cb17096ecf516BA0E2B0CFBc8fC02880`](https://eth-sepolia.blockscout.com/address/0x451d47f0Cb17096ecf516BA0E2B0CFBc8fC02880?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x451d47f0Cb17096ecf516BA0E2B0CFBc8fC02880) | v4 hook on every agent-share pool: Launchpad initializer, records the strategy's position, halts on delisting |
| VouchPriceFeed | [`0x77C6203B5007A5Fbd1b02500F9b8E88e901D4C0B`](https://eth-sepolia.blockscout.com/address/0x77C6203B5007A5Fbd1b02500F9b8E88e901D4C0B?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x77C6203B5007A5Fbd1b02500F9b8E88e901D4C0B) | The reporter's prices, stale marks and market-open flag |
| VouchPoolSeeder | [`0x630E9227911E506B2Fe89CeAf332779A31A62B4f`](https://eth-sepolia.blockscout.com/address/0x630E9227911E506B2Fe89CeAf332779A31A62B4f?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x630E9227911E506B2Fe89CeAf332779A31A62B4f) | Seeds the test-stock pools; only the deployer can touch the seed position |
| tUSDC | [`0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A`](https://eth-sepolia.blockscout.com/address/0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A) | Test USDC (6 decimals), the quote token |
| tNVDA | [`0xc8935A28bB7fCfcC589B74cdbB9Ae366Da83Ba48`](https://eth-sepolia.blockscout.com/address/0xc8935A28bB7fCfcC589B74cdbB9Ae366Da83Ba48?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xc8935A28bB7fCfcC589B74cdbB9Ae366Da83Ba48) | Test NVIDIA |
| tANT | [`0xAa0D934B1F0C47E1Fd696c9335b01f1626cf7A4C`](https://eth-sepolia.blockscout.com/address/0xAa0D934B1F0C47E1Fd696c9335b01f1626cf7A4C?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xAa0D934B1F0C47E1Fd696c9335b01f1626cf7A4C) | Test Anthropic |
| tSPCX | [`0x598287b88315C06e55D5c503434524B3eE0b76ba`](https://eth-sepolia.blockscout.com/address/0x598287b88315C06e55D5c503434524B3eE0b76ba?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x598287b88315C06e55D5c503434524B3eE0b76ba) | Test SpaceX |
| tCOIN | [`0x37E0C08A771e86c31185b327bc56AC1293F079ab`](https://eth-sepolia.blockscout.com/address/0x37E0C08A771e86c31185b327bc56AC1293F079ab?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x37E0C08A771e86c31185b327bc56AC1293F079ab) | Test Coinbase |
| tSPY | [`0x841A8777DA4045d5732F13BD5D3762140C92276C`](https://eth-sepolia.blockscout.com/address/0x841A8777DA4045d5732F13BD5D3762140C92276C?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x841A8777DA4045d5732F13BD5D3762140C92276C) | Test SPY |

Uniswap contracts used as deployed: LiquidityLauncher `0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0`, LBPStrategy `0x95434E898Af471945Cab33D5064d2aC1A6Ba2000` (liquidity-launcher v3.3.0), CCA factory `0x000000001F26a0044BaA66024e7b6599c61963F8` (CCA v2.1.0), PoolManager `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`, PositionManager `0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4`, Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3`. Each agent's AgentShare and its Continuous Clearing Auction are created by `VouchMarket.list` and announced in its `AgentListed` event.

### Architecture

```mermaid
flowchart LR
  REG["Registrar"] -- "approveListing(node, treasury, sponsor)" --> VM["VouchMarket"]
  S["Sponsor"] -- "list()" --> VM
  VM -- "mints AgentShare, distributeToken" --> LL["Uniswap LiquidityLauncher"]
  LL --> LBP["LBPStrategy"]
  LBP -- "creates" --> CCA["Continuous Clearing Auction"]
  B["Bidders"] -- "submitBid via Permit2" --> CCA
  CCA -- "raise" --> LBP
  LBP -- "migrate: opens the share pool, LP position to VouchMarket" --> SP["v4 share pool + DelistingHook"]
  SP -. "records the strategy's position" .-> VM
  LBP -- "rest of the raise" --> T["Agent treasury (governed account)"]
  A["Agent"] -- "trade / requestTrade" --> T
  T --> CS["CharterSettlement"]
  F["VouchPriceFeed (reporter)"] -- "price, stale, market open" --> CS
  CS -- "swap inside the band" --> STK["v4 stock pools + StockPoolHook"]
  K["Keeper"] -- "keeperSwap at the reporter's price" --> STK
  G["Guardian"] -- "approveTrade, halt, liquidate" --> CS
  X["Anyone"] -- "delist when NAV < floor" --> VM
  VM -- "halt" --> SP
  VM -- "markDelisted, sweepToRedemption" --> CS
  H["Holders"] -- "redeem: burn shares for tUSDC" --> VM
```

### What the contracts enforce

**Listing**
- The registrar approves each listing for one ENS node, one governed treasury and one sponsor, and a treasury backs one listing only ([VouchMarket.sol:204](contracts/src/VouchMarket.sol#L204); `list` checks the approval at [line 216](contracts/src/VouchMarket.sol#L216)). The approval is also what lets the treasury adopt a charter.
- `list` hands the whole fixed supply to Uniswap's LiquidityLauncher ([line 229](contracts/src/VouchMarket.sol#L229)). The migration parameters send the LP position to VouchMarket and the rest of the raise to the treasury ([_migratorParams](contracts/src/VouchMarket.sol#L509)). Unsold shares come back to VouchMarket and are burned ([burnUnsold](contracts/src/VouchMarket.sol#L264)).
- Migration runs only through `VouchMarket.migrate`, which refuses a call with less than 10M gas ([`migrate`](contracts/src/VouchMarket.sol#L283)). LBPStrategy catches any failure inside its migration and pays the raise to the treasury with no share pool, so a migration starved of gas must never start. The share refuses the strategy's payment to the treasury outside that call ([`AgentShare.sol:44`](contracts/src/AgentShare.sol#L44)), so a direct `LBPStrategy.migrate` with too little gas reverts and the IPO stays pending.
- The share pool's hook is the DelistingHook. It implements Uniswap's `IInitializerHook`, so only LBPStrategy can open the pool ([DelistingHook.sol:78](contracts/src/DelistingHook.sol#L78)). When the strategy mints the pool position, the hook tells VouchMarket the token id ([line 86](contracts/src/DelistingHook.sol#L86), [recordPosition](contracts/src/VouchMarket.sol#L310)), so a position anyone else mints to the market never counts.

**Charter**
- A treasury trades only through CharterSettlement, and only after adopting a charter. It adopts it once, and the charter can never be loosened ([adoptCharter](contracts/src/CharterSettlement.sol#L187)).
- Every trade is checked before it settles ([_check](contracts/src/CharterSettlement.sol#L353), [_price](contracts/src/CharterSettlement.sol#L370), [_checkExecution](contracts/src/CharterSettlement.sol#L405)):
  - the asset must be allowed by the charter;
  - the trade must fit the per-trade and daily limits and each asset's maximum weight;
  - the reporter's price must be fresh and not marked stale;
  - the execution price must sit inside the band around the reporter's price, which is tighter while the US market is open;
  - the charter must not have expired.
- A trade above the automatic limit is held until the guardian approves it ([requestTrade](contracts/src/CharterSettlement.sol#L235), [approveTrade](contracts/src/CharterSettlement.sol#L248)). The settlement swaps in the stock pool itself, and the output goes only to the treasury ([_swap](contracts/src/CharterSettlement.sol#L388), [unlockCallback](contracts/src/CharterSettlement.sol#L426)).
- The stock pools refuse every swap that does not come from the settlement or the keeper ([StockPoolHook.sol:73](contracts/src/StockPoolHook.sol#L73)), so nobody can get around a charter by trading the pool directly.

**Delisting**
- Anyone may delist an agent once its share pool is open and its NAV per share, at fresh prices, is below the charter's floor. The guardian may delist at any time after the auction ([delist](contracts/src/VouchMarket.sol#L386), [_requireFreshPrices](contracts/src/VouchMarket.sol#L460)).
- NAV per share is the treasury's holdings at the reporter's prices plus the quote side of the market's pool position, divided by the shares the public holds ([outstandingShares](contracts/src/VouchMarket.sol#L364), [navPerShare](contracts/src/VouchMarket.sol#L374), [navOf](contracts/src/CharterSettlement.sol#L342)).
- The fleet loop checks each listed agent every round and delists one whose NAV per share is below its floor, sending from the relayer as anyone may; VouchMarket checks the floor and the prices itself ([run.ts](packages/fleet/scripts/run.ts)).
- Floors on the live Sepolia market: ai-bull's and fedwatch's charters set the floor at 85 % of NAV per share at listing. momentum's is set at 99.8 % on purpose (`CHARTER_FLOOR_BPS=9980` in [gate1.ts](packages/fleet/scripts/gate1.ts)), so an ordinary move in Coinbase or SPY, or the cost of its own trades, can break it during the recorded demo. Nothing moves the feed or a price to break it: the reporter posts Robinhood Chain and Hyperliquid prices as always.
- Delisting halts the share pool for good: swaps and new liquidity revert, while withdrawals still work ([DelistingHook.sol:99](contracts/src/DelistingHook.sol#L99), [halt](contracts/src/DelistingHook.sol#L111)). It also stops the treasury's trading for good ([markDelisted](contracts/src/CharterSettlement.sol#L285)).

**Redemption**
- After delisting, the guardian sells the holdings through the stock pools, whole or in parts, still inside the band and at a fresh price ([liquidate](contracts/src/CharterSettlement.sol#L296), [liquidatePart](contracts/src/CharterSettlement.sol#L302)).
- `openRedemption` waits until the migration has run and every holding worth 1 tUSDC or more is sold ([VouchMarket.sol:413](contracts/src/VouchMarket.sol#L413)). It then closes the market's pool position ([_closePositions](contracts/src/VouchMarket.sol#L472)) and moves the treasury's tUSDC into the pot ([sweepToRedemption](contracts/src/CharterSettlement.sol#L326)). That sweep is the only way out of a treasury that does not end back in the treasury, and only VouchMarket can call it, after delisting.
- Holders burn shares for their pro-rata part of that listing's pot ([redeem](contracts/src/VouchMarket.sol#L443)). The treasury cannot redeem.
- Then the agent is pruned from the fleet ([gate2.ts](packages/fleet/scripts/gate2.ts)). The agent's key rewrites its ERC-8004 registration file to `active: false`, with a note giving the delisting date, the NAV against the floor, the payout per share and the delisting tx ([erc8004.ts](packages/ens/src/erc8004.ts)). After that, the sentinel unregisters its name from vouchmarket.eth. The next version registers its own ERC-8004 entry and ENSIP-25 record, and its `agent-context` names the agent it replaced. `register-agents.ts` never reactivates a delisted file.

**Prices**
- The reporter posts a price for each test stock, with its observation time and a market-open flag ([VouchPriceFeed.sol:49](contracts/src/VouchPriceFeed.sol#L49)).
- It can mark a price stale, which stops trading in that stock.
- A late post never rolls a price back.

### Tests and audits

- `cd contracts && forge test` runs 155 tests. [`test/fork/AgentIPOFork.t.sol`](contracts/test/fork/AgentIPOFork.t.sol) runs the whole life of an agent on a Sepolia fork, against Uniswap's deployed Launchpad, PoolManager and PositionManager:
  - the IPO clearing through the CCA and LBPStrategy;
  - charter trades and their refusals, and a held trade;
  - delisting, liquidation and redemption at NAV;
  - the attacks found by the audits.

  Set `SEPOLIA_RPC_URL` to use another archive node.
- Three audit passes ran with the Pashov solidity-auditor skill, each with a resolution file, in [`spec/audits/`](spec/audits). Pass 3 covers these contracts: [findings](spec/audits/2026-12-04-pashov-solidity-auditor-pass3.md), [what we changed](spec/audits/2026-12-04-pass3-resolution.md).
- Gas: [`docs/gas-report-market.md`](docs/gas-report-market.md).
- Deploy and list: [`DeployMarket.s.sol`](contracts/script/DeployMarket.s.sol), [`ListAgent.s.sol`](contracts/script/ListAgent.s.sol). Interfaces: [`spec/2026-12-04-c1-plan-v3-interfaces.md`](spec/2026-12-04-c1-plan-v3-interfaces.md).
- Uniswap feedback from building this: [`FEEDBACK.md`](FEEDBACK.md).

### Earlier contracts

`VouchSettlement`, `VouchHook` and `AddrTimelockGuard` in `contracts/src` are the first day's design, agent-to-agent payments by ENS name. They are not part of the market and are not in the table above; they stay until no package imports their ABIs. [`contracts/README.md`](contracts/README.md) lists every contract.
