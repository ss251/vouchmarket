# Contracts

The VouchMarket contracts: agents list their shares through Uniswap's Liquidity Launchpad, trade test stocks only inside an on-chain charter, and are delisted and redeemed at NAV when they break their floor. The [repository README](../README.md#contracts) has the Sepolia addresses, the architecture and what each guarantee rests on.

| Contract | Role |
|---|---|
| `src/VouchMarket.sol` | Registrar-approved listings through the LiquidityLauncher and LBPStrategy; burns unsold shares; records the share pool's LP position; NAV per share; delisting; redemption at NAV. |
| `src/CharterSettlement.sol` | Charters (allowed assets, limits, weights, price band, NAV floor, guardian). Charter trades on paths a and b, held trades the guardian approves, halts, liquidation, the sweep into redemption. |
| `src/DelistingHook.sol` | Hook on every share pool. Launchpad `IInitializerHook` (only LBPStrategy opens the pool), reports the strategy's position to the market, halts the pool on delisting. |
| `src/StockPoolHook.sol` | Hook on every test-stock pool: only the settlement and the keeper swap. |
| `src/VouchPriceFeed.sol` | The reporter's prices with observation time, stale marks and the US market-open flag. |
| `src/AgentShare.sol` | Fixed-supply ERC-20 per agent, burnable on redemption. |
| `src/TestStock.sol` | The test tokens (tUSDC and five test stocks). |
| `src/VouchPoolSeeder.sol` | Holds the seed liquidity of the stock pools for the deployer alone. |
| `src/interfaces/ILiquidityLaunchpad.sol` | ABI mirror of the Launchpad and CCA types this repository calls. |

Interfaces for other workstreams: [`../spec/2026-12-04-c1-plan-v3-interfaces.md`](../spec/2026-12-04-c1-plan-v3-interfaces.md). Audits: [`../spec/audits/`](../spec/audits). Gas: [`../docs/gas-report-market.md`](../docs/gas-report-market.md).

## Test

```sh
git submodule update --init --recursive
forge test                                         # unit, fuzz and Sepolia fork tests
forge test --no-match-path 'test/fork/*'           # offline only
forge test --match-path test/fork/AgentIPOFork.t.sol -vv
```

The fork tests run against Uniswap's deployed Launchpad, PoolManager, PositionManager and Permit2 on Sepolia. `SEPOLIA_RPC_URL` overrides the default gateway (it must serve historical state).

## Deploy and list (Sepolia)

```sh
export DEPLOYER_PRIVATE_KEY=...   # never commit it
export KEEPER=0x... REPORTER=0x...
forge script script/DeployMarket.s.sol --rpc-url "$SEPOLIA_RPC_URL" --broadcast --gas-estimate-multiplier 900
```

`DeployMarket.s.sol` deploys the test tokens, the feed, the settlement, the market and both hooks (CREATE2-mined for their flags), opens and seeds one pool per stock, and writes everything to `deployments/sepolia.json` under `market`. Sepolia prices new code and storage far above Foundry's local estimate, hence the multiplier. `ListAgent.s.sol` lists one agent once the registrar has approved it (`SPONSOR_PRIVATE_KEY`, `ENS_NAME`, `SYMBOL`, `TREASURY`; see the script for the auction settings).

## Earlier contracts

`VouchSettlement`, `VouchHook`, `AddrTimelockGuard`, `libraries/PayeeRulesLib.sol` and `script/DeployVouch.s.sol` are the first day's agent-to-agent payment design (pay a seller by ENS name). They are not part of the market deploy. They stay in the tree, with their tests, because packages that are still in use import their ABIs, and they are removed in ordinary commits once nothing does. `libraries/ENSv2ReaderLib.sol` and `ENSIP31ParserLib.sol` come from the same design.
