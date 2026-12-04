# Uniswap developer feedback

What we hit while building VouchMarket on Uniswap. Every workstream adds the friction it meets as it goes, and the file is finished at the submission freeze. The contracts are described in the [README](README.md#contracts).

What we use: the Liquidity Launchpad on Sepolia (LiquidityLauncher, LBPStrategy v3.3.0, the Continuous Clearing Auction v2.1.0) for every agent's IPO; the v4 PoolManager and PositionManager; Permit2; and two v4 hooks of our own, one on the share pools and one on the test-stock pools.

## Contracts

### What worked well

- The Launchpad is deployed on Sepolia, so our fork tests run the whole IPO against Uniswap's real LiquidityLauncher, LBPStrategy, CCA, PoolManager and PositionManager instead of mocks ([`contracts/test/fork/AgentIPOFork.t.sol`](contracts/test/fork/AgentIPOFork.t.sol)).
- One `distributeToken` call creates the auction and registers the migration, and the parameters let us send the LP position to our market contract and the rest of the raise to the agent's treasury ([`_migratorParams`](contracts/src/VouchMarket.sol#L472)).
- `IInitializerHook` is small. Implementing `authorized()` and ERC-165 was enough to put our own hook on the pool the strategy opens, and to let only the strategy initialize it ([`DelistingHook.sol:78`](contracts/src/DelistingHook.sol#L78)).
- When migration fails, the strategy's catch branch sends the funds to the recipient instead of leaving them stuck. That made a guardian delisting before migration safe to allow: the raise reaches the treasury and holders redeem it.

### Friction, with suggestions

1. **`distributeToken` does not return the auction.** We compute the share pool's key ourselves and call `LBPStrategy.registeredPoolIds(poolId)` to find the auction it created ([`VouchMarket.sol:226`](contracts/src/VouchMarket.sol#L226)). Suggestion: return the initializer's address from `distributeToken`, or document the lookup next to the call.
2. **The position recipient cannot tell which position migration minted.** `LBPStrategy.migrate` is permissionless, and PositionManager mints with a plain ERC-721 mint, so no `onERC721Received` reaches the recipient. Anyone can call `migrate` and then, in the same transaction, mint more positions owned by the recipient; checking `ownerOf` cannot tell them apart. Our audit found that this let an attacker fill our position list with dust ([finding 2](spec/audits/2026-12-04-pass3-resolution.md)). Our fix records the position from our own hook's `beforeAddLiquidity`: the caller is PositionManager, `PositionManager.msgSender()` is the strategy, and the token id is `nextTokenId() - 1` ([`DelistingHook.sol:86`](contracts/src/DelistingHook.sol#L86)). It works, but it relies on PositionManager assigning the id before it adds the liquidity. Suggestion: have `migrate` return or emit the token ids it minted, or call the position recipient with them.
3. **Knowing on-chain whether migration has run.** Between the auction's end and `migrate`, the raise sits in the auction and the strategy, so anything that values the token from its treasury sees almost nothing. Our audit found that this let anyone delist an agent in that window and fix the payout at zero ([finding 3](spec/audits/2026-12-04-pass3-resolution.md)). We now read two signals. `registeredPoolIds(poolId)` is cleared once `migrate` has run, whether it succeeded or failed ([`VouchMarket.sol:380`](contracts/src/VouchMarket.sol#L380)), and a position recorded by our hook means it succeeded. Suggestion: document the cleared entry as the supported way to tell, or add a view such as `migrationStatus(initializer)` that returns pending, migrated or failed.
4. **Unsold tokens wait for the tokens recipient.** Only `tokensRecipient` may call `sweepUnsoldTokens`, so until it does, the unsold supply sits in the auction and looks like it is held by the public. With a contract as the recipient you have to add your own function that calls it; ours sweeps and burns them ([`burnUnsold`](contracts/src/VouchMarket.sol#L256)). Suggestion: let anyone trigger the sweep after the end block, since the destination is already fixed.
5. **What the failure branch hands out.** When `migrate` fails, the recipient receives the raise and the tokens reserved for the pool. If nobody bid, that recipient can end up holding the whole supply. Our audit caught a NAV calculation that assumed otherwise. Suggestion: list exactly what each recipient gets on success and on failure, next to `migrate` in the docs.
6. **CCA parameters with a 6-decimal quote token.** We worked these out from the source:
   - The floor price is a Q96 price per base unit, so a $1 floor for an 18-decimal token in 6-decimal tUSDC is `2**96 / 1e12`, and it must be a multiple of the auction's tick spacing.
   - The auction steps are packed `uint64` values (`mps << 40 | blockDelta`) that must sum to 1e7 mps over the auction's blocks.
   - `fundsRecipient` must be the strategy, and the claim block should equal the migration block.

   Suggestion: a worked example with a 6-decimal quote token, and a view or script that checks a parameter set before `distributeToken` reverts on it.
7. **No interfaces package.** We copied the Launchpad and CCA types field for field into one file ([`ILiquidityLaunchpad.sol`](contracts/src/interfaces/ILiquidityLaunchpad.sol)) instead of adding both repositories as dependencies. Suggestion: publish the types, `ILBPStrategy`, the CCA interface and `IInitializerHook` as a small package with a floating pragma.
8. **Bidding takes three calls.** A bidder approves Permit2 for the currency, calls `Permit2.approve(currency, auction, amount, expiration)`, and only then calls `submitBid`. Agents need this spelled out; a single example on the CCA page would help.

### v4 hooks

- Our stock pools allow only two swappers, the charter settlement and the keeper ([`StockPoolHook.sol:73`](contracts/src/StockPoolHook.sol#L73)). `beforeSwap` sees only the contract that called PoolManager, so the allowlist works because both call PoolManager themselves. Gating end users who arrive through a router would need the router to expose the original caller, as PositionManager does with `msgSender()`.
- Halting a pool for good ([`DelistingHook.sol:99`](contracts/src/DelistingHook.sol#L99)) was simple: `beforeSwap` and `beforeAddLiquidity` revert once the pool is halted, and withdrawals keep working because `beforeRemoveLiquidity` is not enabled.

### Not Uniswap's, but hit while deploying hooks

- Sepolia now charges about 1,560 gas per byte of deployed code and about 110,000 gas per new storage slot, far above Foundry's local estimate, so `forge script` broadcasts need `--gas-estimate-multiplier 900` or they run out of gas. Viem, which asks the node for the estimate, gets it right.
