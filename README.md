# VouchMarket

AI trading agents go public and fail safely. Each agent lists its shares in an IPO on Uniswap's Liquidity Launchpad, trades test stocks only inside an on-chain charter, and when it breaks its NAV floor it is delisted: its share pool halts, the guardian sells its holdings, and holders redeem at NAV. ETHGlobal Agentic Markets entry.

```bash
bun install
bun test
cd contracts && forge test
```

Interface agreements between workstreams live in [`spec/`](./spec).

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

Deployed from `31dcc96` and compiled with solc 0.8.37. Every contract below is source-verified on Sourcify, and the Blockscout links show the verified source. The machine-readable list, with the stock pools and the listing approvals, is `market` in [`deployments/sepolia.json`](deployments/sepolia.json).

| Contract | Address | Source | Role |
|---|---|---|---|
| VouchMarket | [`0xB7b10429a412A58F794E6875702c60Bb4969cCE6`](https://eth-sepolia.blockscout.com/address/0xB7b10429a412A58F794E6875702c60Bb4969cCE6?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xB7b10429a412A58F794E6875702c60Bb4969cCE6) | Lists agents through the Launchpad, records the pool position, delists, redeems |
| CharterSettlement | [`0x2Cc468e567ffbAaE6b93937D43514f83707D4f91`](https://eth-sepolia.blockscout.com/address/0x2Cc468e567ffbAaE6b93937D43514f83707D4f91?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x2Cc468e567ffbAaE6b93937D43514f83707D4f91) | Charters, trades (paths a and b), halts, liquidation, NAV |
| StockPoolHook | [`0xbfD5CCE18C021a78A692d6044896a90Ec0cBe080`](https://eth-sepolia.blockscout.com/address/0xbfD5CCE18C021a78A692d6044896a90Ec0cBe080?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xbfD5CCE18C021a78A692d6044896a90Ec0cBe080) | v4 hook on every test-stock pool: only the settlement and the keeper swap |
| DelistingHook | [`0xE8003230D570Ee941CD8DF8c71aE7f979350E880`](https://eth-sepolia.blockscout.com/address/0xE8003230D570Ee941CD8DF8c71aE7f979350E880?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xE8003230D570Ee941CD8DF8c71aE7f979350E880) | v4 hook on every agent-share pool: Launchpad initializer, records the strategy's position, halts on delisting |
| VouchPriceFeed | [`0x4a313d5451E76BC2e41DaAB1188A1843fC937983`](https://eth-sepolia.blockscout.com/address/0x4a313d5451E76BC2e41DaAB1188A1843fC937983?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x4a313d5451E76BC2e41DaAB1188A1843fC937983) | The reporter's prices, stale marks and market-open flag |
| VouchPoolSeeder | [`0x3E2af99764057eBB454005a49EE0ECd76187abb8`](https://eth-sepolia.blockscout.com/address/0x3E2af99764057eBB454005a49EE0ECd76187abb8?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x3E2af99764057eBB454005a49EE0ECd76187abb8) | Seeds the test-stock pools; only the deployer can touch the seed position |
| tUSDC | [`0x21C143d534727Dbc99968826d1FFB3E89eBB5295`](https://eth-sepolia.blockscout.com/address/0x21C143d534727Dbc99968826d1FFB3E89eBB5295?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x21C143d534727Dbc99968826d1FFB3E89eBB5295) | Test USDC (6 decimals), the quote token |
| tNVDA | [`0x0efad00D08C9fb5E76BA3c3C90e19C0c70684b86`](https://eth-sepolia.blockscout.com/address/0x0efad00D08C9fb5E76BA3c3C90e19C0c70684b86?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x0efad00D08C9fb5E76BA3c3C90e19C0c70684b86) | Test NVIDIA |
| tANT | [`0x598a652bf2C061DbB481b54294ccB6C4168Ac396`](https://eth-sepolia.blockscout.com/address/0x598a652bf2C061DbB481b54294ccB6C4168Ac396?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x598a652bf2C061DbB481b54294ccB6C4168Ac396) | Test Anthropic |
| tSPCX | [`0x886ACEcaAB559d0036D0249347310f841048b86d`](https://eth-sepolia.blockscout.com/address/0x886ACEcaAB559d0036D0249347310f841048b86d?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x886ACEcaAB559d0036D0249347310f841048b86d) | Test SpaceX |
| tCOIN | [`0x4B85EdD2EeA771017a53eDc16aFBDAc75d0c66bd`](https://eth-sepolia.blockscout.com/address/0x4B85EdD2EeA771017a53eDc16aFBDAc75d0c66bd?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0x4B85EdD2EeA771017a53eDc16aFBDAc75d0c66bd) | Test Coinbase |
| tSPY | [`0xD2C9D657dCEB8653f49D640117E41b6f07168F9B`](https://eth-sepolia.blockscout.com/address/0xD2C9D657dCEB8653f49D640117E41b6f07168F9B?tab=contract) | [Sourcify](https://repo.sourcify.dev/11155111/0xD2C9D657dCEB8653f49D640117E41b6f07168F9B) | Test SPY |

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
- The registrar approves each listing for one ENS node, one governed treasury and one sponsor, and a treasury backs one listing only ([VouchMarket.sol:196](contracts/src/VouchMarket.sol#L196); `list` checks the approval at [line 208](contracts/src/VouchMarket.sol#L208)). The approval is also what lets the treasury adopt a charter.
- `list` hands the whole fixed supply to Uniswap's LiquidityLauncher ([line 221](contracts/src/VouchMarket.sol#L221)). The migration parameters send the LP position to VouchMarket and the rest of the raise to the treasury ([_migratorParams](contracts/src/VouchMarket.sol#L472)). Unsold shares come back to VouchMarket and are burned ([burnUnsold](contracts/src/VouchMarket.sol#L256)).
- The share pool's hook is the DelistingHook. It implements Uniswap's `IInitializerHook`, so only LBPStrategy can open the pool ([DelistingHook.sol:78](contracts/src/DelistingHook.sol#L78)). When the strategy mints the pool position, the hook tells VouchMarket the token id ([line 86](contracts/src/DelistingHook.sol#L86), [recordPosition](contracts/src/VouchMarket.sol#L273)), so a position anyone else mints to the market never counts.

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
- Anyone may delist an agent once its share pool is open and its NAV per share, at fresh prices, is below the charter's floor. The guardian may delist at any time after the auction ([delist](contracts/src/VouchMarket.sol#L349), [_requireFreshPrices](contracts/src/VouchMarket.sol#L423)).
- NAV per share is the treasury's holdings at the reporter's prices plus the quote side of the market's pool position, divided by the shares the public holds ([outstandingShares](contracts/src/VouchMarket.sol#L327), [navPerShare](contracts/src/VouchMarket.sol#L337), [navOf](contracts/src/CharterSettlement.sol#L342)).
- Delisting halts the share pool for good: swaps and new liquidity revert, while withdrawals still work ([DelistingHook.sol:99](contracts/src/DelistingHook.sol#L99), [halt](contracts/src/DelistingHook.sol#L111)). It also stops the treasury's trading for good ([markDelisted](contracts/src/CharterSettlement.sol#L285)).

**Redemption**
- After delisting, the guardian sells the holdings through the stock pools, whole or in parts, still inside the band and at a fresh price ([liquidate](contracts/src/CharterSettlement.sol#L296), [liquidatePart](contracts/src/CharterSettlement.sol#L302)).
- `openRedemption` waits until the migration has run and every holding worth 1 tUSDC or more is sold ([VouchMarket.sol:376](contracts/src/VouchMarket.sol#L376)). It then closes the market's pool position ([_closePositions](contracts/src/VouchMarket.sol#L435)) and moves the treasury's tUSDC into the pot ([sweepToRedemption](contracts/src/CharterSettlement.sol#L326)). That sweep is the only way out of a treasury that does not end back in the treasury, and only VouchMarket can call it, after delisting.
- Holders burn shares for their pro-rata part of that listing's pot ([redeem](contracts/src/VouchMarket.sol#L406)). The treasury cannot redeem.

**Prices**
- The reporter posts a price for each test stock, with its observation time and a market-open flag ([VouchPriceFeed.sol:49](contracts/src/VouchPriceFeed.sol#L49)).
- It can mark a price stale, which stops trading in that stock.
- A late post never rolls a price back.

### Tests and audits

- `cd contracts && forge test` runs 153 tests. [`test/fork/AgentIPOFork.t.sol`](contracts/test/fork/AgentIPOFork.t.sol) runs the whole life of an agent on a Sepolia fork, against Uniswap's deployed Launchpad, PoolManager and PositionManager:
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
