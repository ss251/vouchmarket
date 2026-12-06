# Uniswap developer feedback

What we hit while building VouchMarket on Uniswap, written down on 4 Dec 2026 (UTC). The contracts are described in the [README](README.md#contracts).

What we use: the Liquidity Launchpad on Sepolia (LiquidityLauncher, LBPStrategy v3.3.0, the Continuous Clearing Auction v2.1.0) for every agent's IPO; the v4 PoolManager, PositionManager, V4Quoter, StateView and Universal Router; Permit2; and two v4 hooks of our own, one on the share pools and one on the test-stock pools. We have a Uniswap Developer Platform key (free tier) and tried the Trading API against our pools; it does not route them, so share trades are quoted and built against v4 directly (below).

## Contracts

### What worked well

- The Launchpad is deployed on Sepolia, so our fork tests run the whole IPO against Uniswap's real LiquidityLauncher, LBPStrategy, CCA, PoolManager and PositionManager instead of mocks ([`contracts/test/fork/AgentIPOFork.t.sol`](contracts/test/fork/AgentIPOFork.t.sol)).
- One `distributeToken` call creates the auction and registers the migration, and the parameters let us send the LP position to our market contract and the rest of the raise to the agent's treasury ([`_migratorParams`](contracts/src/VouchMarket.sol#L509)).
- `IInitializerHook` is small. Implementing `authorized()` and ERC-165 was enough to put our own hook on the pool the strategy opens, and to let only the strategy initialize it ([`DelistingHook.sol:78`](contracts/src/DelistingHook.sol#L78)).
- When migration fails, the strategy's catch branch sends the funds to the recipient instead of leaving them stuck. That made a guardian delisting before migration safe to allow: the raise reaches the treasury and holders redeem it.

### Friction, with suggestions

1. **`distributeToken` does not return the auction.** We compute the share pool's key ourselves and call `LBPStrategy.registeredPoolIds(poolId)` to find the auction it created ([`VouchMarket.sol:234`](contracts/src/VouchMarket.sol#L234)). Suggestion: return the initializer's address from `distributeToken`, or document the lookup next to the call.
2. **The position recipient cannot tell which position migration minted.** `LBPStrategy.migrate` is permissionless, and PositionManager mints with a plain ERC-721 mint, so no `onERC721Received` reaches the recipient. Anyone can call `migrate` and then, in the same transaction, mint more positions owned by the recipient; checking `ownerOf` cannot tell them apart. Our audit found that this let an attacker fill our position list with dust ([finding 2](spec/audits/2026-12-04-pass3-resolution.md)). Our fix records the position from our own hook's `beforeAddLiquidity`: the caller is PositionManager, `PositionManager.msgSender()` is the strategy, and the token id is `nextTokenId() - 1` ([`DelistingHook.sol:86`](contracts/src/DelistingHook.sol#L86)). It works, but it relies on PositionManager assigning the id before it adds the liquidity. Suggestion: have `migrate` return or emit the token ids it minted, or call the position recipient with them.
3. **Knowing on-chain whether migration has run.** Between the auction's end and `migrate`, the raise sits in the auction and the strategy, so anything that values the token from its treasury sees almost nothing. Our audit found that this let anyone delist an agent in that window and fix the payout at zero ([finding 3](spec/audits/2026-12-04-pass3-resolution.md)). We now read two signals. `registeredPoolIds(poolId)` is cleared once `migrate` has run, whether it succeeded or failed ([`VouchMarket.sol:417`](contracts/src/VouchMarket.sol#L417)), and a position recorded by our hook means it succeeded. Suggestion: document the cleared entry as the supported way to tell, or add a view such as `migrationStatus(initializer)` that returns pending, migrated or failed.
4. **Unsold tokens wait for the tokens recipient.** Only `tokensRecipient` may call `sweepUnsoldTokens`, so until it does, the unsold supply sits in the auction and looks like it is held by the public. With a contract as the recipient you have to add your own function that calls it; ours sweeps and burns them ([`burnUnsold`](contracts/src/VouchMarket.sol#L264)). Suggestion: let anyone trigger the sweep after the end block, since the destination is already fixed.
5. **An out-of-gas migration succeeds, as a failure.** `migrate` wraps the migration in a try/catch, so when the pool's liquidity call runs out of gas, the catch pays the raise and the pool reserve to the recipient and the transaction succeeds with no pool. `eth_estimateGas` returns the lowest limit at which the transaction does not revert, and with a try/catch that limit is the failure branch. Our first live IPO on Sepolia hit exactly this: the estimate gave 2.98M, PoolManager.modifyLiquidity ran out of gas, and the auction's whole raise went to the treasury with no share pool ([tx](https://eth-sepolia.blockscout.com/tx/0x51abc16b98496eda8472c6a8d0baf55162a518e66cdaa5dd202921986b08f5bb)). A successful migration there costs about 3.1M. Anyone can force the branch the same way, since `migrate` is permissionless. We now migrate only through our own function, which requires 10M gas, and our share token refuses the strategy's payment to the treasury outside that call ([`migrate`](contracts/src/VouchMarket.sol#L283), [`AgentShare.sol:44`](contracts/src/AgentShare.sol#L44)). Suggestion: have `migrate` check `gasleft()` against a floor before the try, or revert when the caught reason is empty (out of gas) instead of taking the failure branch.
6. **What the failure branch hands out.** When `migrate` fails, the recipient receives the raise and the tokens reserved for the pool. If nobody bid, that recipient can end up holding the whole supply. Our audit caught a NAV calculation that assumed otherwise. Suggestion: list exactly what each recipient gets on success and on failure, next to `migrate` in the docs.
7. **CCA parameters with a 6-decimal quote token.** We worked these out from the source:
   - The floor price is a Q96 price per base unit, so a $1 floor for an 18-decimal token in 6-decimal tUSDC is `2**96 / 1e12`, and it must be a multiple of the auction's tick spacing.
   - The auction steps are packed `uint64` values (`mps << 40 | blockDelta`) that must sum to 1e7 mps over the auction's blocks.
   - `fundsRecipient` must be the strategy, and the claim block should equal the migration block.

   Suggestion: a worked example with a 6-decimal quote token, and a view or script that checks a parameter set before `distributeToken` reverts on it.
8. **No interfaces package.** We copied the Launchpad and CCA types field for field into one file ([`ILiquidityLaunchpad.sol`](contracts/src/interfaces/ILiquidityLaunchpad.sol)) instead of adding both repositories as dependencies. Suggestion: publish the types, `ILBPStrategy`, the CCA interface and `IInitializerHook` as a small package with a floating pragma.
9. **Bidding takes three calls.** A bidder approves Permit2 for the currency, calls `Permit2.approve(currency, auction, amount, expiration)`, and only then calls `submitBid`. Agents need this spelled out; a single example on the CCA page would help.

10. **A bid at exactly the clearing price cannot use `exitBid`.** Such a bid is only partly filled, so `exitBid` reverts on it, and it has to go through `exitPartiallyFilledBid(bidId, lastFullyFilledCheckpointBlock, outbidBlock)`. The hint is the last checkpoint whose clearing price is strictly below the bid's max price; we find it by walking the auction's checkpoint list from the bid's start block ([`lastFullyFilledCheckpoint`](packages/fleet/src/ipo.ts#L140), [`settleBid`](packages/fleet/src/ipo.ts#L160)). On our momentum IPO a bidder's 1,300.97 shares stayed in the auction until we did this, because our settlement had only handled bids above the clearing price ([a34b3f4](https://github.com/ss251/vouchmarket/commit/a34b3f4)). The exit is [0x5bda51e7…](https://sepolia.etherscan.io/tx/0x5bda51e749f1b69d93666b49da377a35cbf3370e13ecdf40c470cb8d9c1da9c1) and the claim is [0x9715bf4a…](https://sepolia.etherscan.io/tx/0x9715bf4aefe86afe55a3b665e107ff4af9b63fd75dbea88dada85d2a1a84ecf9). After every bid had been claimed, 2 wei of shares were still in the auction from rounding. Suggestion: add a view that returns which exit a bid needs, with its hint, or let `exitBid` handle the partly filled case when the hint can be computed on-chain. The CCA page should also say plainly that a bid at the clearing price is partly filled.
### v4 hooks

- Our stock pools allow only two swappers, the charter settlement and the keeper ([`StockPoolHook.sol:73`](contracts/src/StockPoolHook.sol#L73)). `beforeSwap` sees only the contract that called PoolManager, so the allowlist works because both call PoolManager themselves. Gating end users who arrive through a router would need the router to expose the original caller, as PositionManager does with `msgSender()`.
- Halting a pool for good ([`DelistingHook.sol:99`](contracts/src/DelistingHook.sol#L99)) was simple: `beforeSwap` and `beforeAddLiquidity` revert once the pool is halted, and withdrawals keep working because `beforeRemoveLiquidity` is not enabled.


## Uniswap API (Trading API) on Sepolia

Share trades are quoted and built against v4 directly (next section); no commit in this repository calls the Trading API. We tried the API with our key, to see whether it could route our pools and how it behaves on Sepolia. It routes a pool whose hook uses `beforeSwap` only after Uniswap Labs allowlists it by hand (item 1 below), so it cannot route ours. Everything below was run against `https://trade-api.gateway.uniswap.org/v1` with a free-tier key. The last run was on 4 Dec 2026 between 20:09 and 20:10 UTC, and every request sent `x-agent-info: {"decision_origin":"human_mediated",...}`.

### What worked

- **An ordinary Sepolia pair quotes.** `/quote` for 0.001 WETH to USDC (`0xfFf9…6B14` to `0x1c7D…7238`, protocols V2, V3 and V4) returned 200 in 1.5 s. It quoted 47.04 USDC through the v3 0.01 % pool `0xFeEd501c…`, with CLASSIC routing, the Permit2 `PermitSingle` typed data, and `autoSlippage` choosing 2.5 %.
- **`/swap` builds the transaction.** Given that quote, `/swap` returned `execute` calldata for Universal Router 2.1.2 (`0x7E4f6c5e…`), which matches the `x-universal-router-version: 2.1.2` response header.
- **Rate limits are visible.** Every response carries `x-ratelimit-limit: 6` and `x-ratelimit-remaining`. We never hit a 429.
- **Validation errors are clear.** A request built with an empty share address came back `400 RequestValidationError: "tokenOut" is not allowed to be empty`.

### Friction, with suggestions

1. **Hooked pools come back as "no liquidity", and a testnet hook cannot be allowlisted.** Quotes from tUSDC into an agent share failed:
   - The share pool is v4 with our DelistingHook and holds about $4,900 of liquidity.
   - With protocols `["V4"]` and with no protocols field, the API returned `404 NoRouteFoundError: No route with sufficient liquidity was found for this pair.`
   - A quote into a test-stock pool (StockPoolHook) returned the same error. That one is correct: the hook lets only two contracts swap.

   [Routing for hooked pools](https://support.uniswap.org/hc/en-us/articles/48291859140621-Routing-for-hooked-pools) explains the cause. Any hook with the `beforeSwap` flag needs manual review, and the review favours hooks "already deployed on an L1 or L2 mainnet". A hook that exists only on Sepolia therefore has no way into routing during a hackathon. The error message still blames liquidity, which sent us checking the pool's reserves first.

   Suggestion: give this case its own error code, such as `HookNotRouted`, that names the pool's hook and links the allowlist guide. Also consider routing any `beforeSwap` hook on testnets, where nothing of value is at stake.
2. **Testnet fee fields are far from the chain.** `/swap` returned `maxFeePerGas` of 0.13 gwei and `gasFee` of 0.00003 ETH, while Sepolia's `eth_gasPrice` read about 0.00000015 gwei at the same moment. `gasFeeUSD` was null. A wallet that trusts these numbers overpays by about six orders of magnitude on Sepolia, although that costs nothing there. Suggestion: take fee data from the chain on testnets, or document that the testnet fee fields are placeholders.
3. **`X-Agent-Info` gives no confirmation.** A valid header leaves no trace in the response. `x-agent-info-status` appears only when the value is malformed, so an integrator cannot tell whether attribution was recorded. Suggestion: return `x-agent-info-status: accepted` on success as well.

## Quoting and swapping v4 directly on Sepolia

Because the Trading API does not route our hooked pools, the API quotes and builds the swap itself and never signs ([`chainPreparer.ts`](apps/api/src/chainPreparer.ts#L195)):

1. It reads the agent's pool key from our market contract, then calls V4Quoter's `quoteExactInputSingle` or `quoteExactOutputSingle` with `eth_call` and empty hook data ([line 209](apps/api/src/chainPreparer.ts#L209)).
2. It reads the trader's ERC-20 allowance to Permit2 and Permit2's allowance to the Universal Router. When the Permit2 allowance is short or expired, it returns a `PermitSingle` for the wallet to sign.
3. It builds `UniversalRouter.execute` with `PERMIT2_PERMIT` (when a permit was signed) and `V4_SWAP`, whose actions are `SWAP_EXACT_IN_SINGLE` or `SWAP_EXACT_OUT_SINGLE`, then `SETTLE_ALL` and `TAKE_ALL` ([`prepareSwap`](apps/api/src/chainPreparer.ts#L272)).

A live run on Sepolia used this route. A buyer approved Permit2 ([0x28534a3e…](https://sepolia.etherscan.io/tx/0x28534a3e0b2204a8df3bc791c615579bd1b4d17e816b02a7a04ac6eeb480ab24)), signed the permit and sent the prepared swap ([0x8fd2236b…](https://sepolia.etherscan.io/tx/0x8fd2236be62a15006e7f65a7f1dd060e87e3bc88b3ec9b4711647a690d255a8f)). It received 81.173 AI-BULL for 100 USDC, as quoted. The same route backs the `quote_buy`, `quote_sell`, `prepare_buy` and `prepare_sell` tools of each agent's MCP server ([`mcp.ts`](apps/api/src/mcp.ts)).

### Friction, with suggestions

1. **Two sources disagree on Sepolia addresses.** We took V4Quoter `0x61B3f201…` from v4-periphery's Sepolia broadcast (`broadcast/DeployV4Quoter.s.sol/11155111/run-latest.json`) and Universal Router `0x3A9D48AB…` from the v4 deployments page.
   - The deployments page now lists a different Quoter, `0x68aFa8b8…`, alongside routers 2.1.1 and 2.1.2.
   - The `deployments.json` feed does not list `0x3A9D48AB…` at all. It names `0x7E4f6c5e…` (2.1.2) as the plain "universalrouter" and adds a v2.2 router that is also the permissioned-pools router.
   - Both quoters point at the same PoolManager and both routers have code, so nothing broke. We just could not tell which address is current and which is superseded.

   Suggestion: one list per chain, with each address marked current or superseded.
2. **Mixed address casing.** The Sepolia table prints StateView all in lower case, while the addresses around it are checksummed. Our StateView constant ended up checksummed except for a lower-case first letter. viem rejected it before sending any read, and our read wrapper turned that error into a null price, so every share price disappeared until we found it ([36104f3](https://github.com/ss251/vouchmarket/commit/36104f3); [`sharePrice.test.ts`](apps/api/test/sharePrice.test.ts) now checks every address the API reads). The mistake was ours, but printing every address in EIP-55 checksummed form would make it easier to avoid.

## Not Uniswap's, but hit while deploying hooks

- Sepolia now charges about 1,560 gas per byte of deployed code and about 110,000 gas per new storage slot, far above Foundry's local estimate, so `forge script` broadcasts need `--gas-estimate-multiplier 900` or they run out of gas. Viem, which asks the node for the estimate, gets it right.

# Bloxchain developer feedback

What we hit using Bloxchain for the agents' treasuries, on Ethereum Sepolia with @bloxchain/sdk 2.0.2 and @bloxchain/contracts 2.0.0 at the official addresses. Our answers to the Bloxchain Builder Feedback Form say the same and are in [`docs/submission/feedback-forms.md`](docs/submission/feedback-forms.md#bloxchain-builder-feedback-form).

Each listed agent's treasury is one BasicAccount shared by the agent (it may only sign charter trades), the sponsor as owner (charter adoption and setup allowances), a relayer that submits and pays gas, and a cold recovery key. The roles and grants are in [`charterPolicy.ts`](packages/governed/src/charterPolicy.ts#L60).

### What worked well

- Allowlisting by target contract and function selector maps directly onto an agent's charter: the agent's role may sign only the settlement's trade and held-trade requests, and no role may sign a transfer.
- A refused action is a real reverted transaction, so the sponsor's attempted withdrawal and the agent's transfer to a rogue address show up on Etherscan as refusals.

### Friction, with suggestions

1. **Gas on Sepolia.** Minting a BasicAccount clone took about 76.7M gas. Role-configuration batches took 19.7M gas (11 actions), 15.7M (8 actions) and 8.0M (4 actions), and guard-configuration batches 21.2M (13 actions) and 8.4M (9 actions). Each treasury needed a lot of faucet ETH, and batches had to be sized carefully.
2. **Reading a refusal.** A meta-transaction the policy refuses reverts the outer call, so we replay it at its block to name the account's own error, such as `SignerNotAuthorized` ([`treasury.ts`](packages/governed/src/treasury.ts#L109)). When the outer call succeeds, the inner call's outcome still has to be read from the receipt's events (`readInnerOutcomes`, `assertInnerSuccess`) before the action counts as done.

   Suggestion: return the inner error from the outer call, or document the replay pattern next to the meta-transaction examples.
3. **Signing.** The meta-transaction digest is signed raw, without the EIP-191 prefix that most wallet signing helpers add by default ([`blox.ts`](packages/governed/src/blox.ts#L60)).

   Suggestion: say so where the SDK's signing helpers are documented.
4. **No amount thresholds.** Policies decide who may call what, not how much, so per-trade and daily limits live in our own settlement contract ([`CharterSettlement.sol`](contracts/src/CharterSettlement.sol#L367)).
5. **Locking the setup.** To stop the owner from revoking the settlement's token allowance or approving another spender later, we remove the setup-only approve grants once setup is done ("sealing", [`seal.ts`](packages/governed/src/seal.ts#L29)). But role-configuration batches support only one-shot meta approval with no time-delay path, so the owner can re-grant a removed permission, or grant itself transfer, in one transaction that takes effect at once. [`docs/api.md`](docs/api.md#L312) states that limit instead of claiming the sponsor can never withdraw.

   Suggestion: a time-delayed path for role configuration, or a one-way lock on a grant, would let an account promise that its owner cannot withdraw.
