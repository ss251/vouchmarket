# Audit pass 3: Pashov solidity-auditor, plan-v3 market contracts

Four agents on Claude Opus 5.5, each with one specialty, over the source bundled on Fri 4 Dec at
12:05 IST (the market-held pool position slices, before `burnUnsold`; agent 2 also read the
`burnUnsold` change that landed in `5aef3f6`): AgentShare, TestStock, VouchPriceFeed, CharterSettlement,
StockPoolHook, DelistingHook, VouchMarket, VouchPoolSeeder and DeployMarket. Uniswap's LBPStrategy
v3.3.0, CCA v2.1.0 and v4 core and periphery were read as context, not audited. What we changed is in
`2026-12-04-pass3-resolution.md`.

## Agent 1 output: math precision, numerical gaps, boundaries

Scope: contracts/src (AgentShare, TestStock, VouchPriceFeed, CharterSettlement, StockPoolHook, DelistingHook, VouchMarket, VouchPoolSeeder), contracts/script/DeployMarket.s.sol.
Out-of-scope context read: LBPStrategy v3.3.0 (migrate / tryMigrate / PositionPlanner.resolve), CCA v2.1.0 (sweepUnsoldTokens, sweepCurrency), v4-periphery PositionManager._mint, v4-core Position.update, test/fork/AgentIPOFork.t.sol.

Totals: 7 FINDINGs, 4 LEADs.

---

FINDING | contract: VouchMarket | function: delist | bug_class: pre-migration-delist-zero-payout | group_key: VouchMarket | delist | pre-migration-delist-zero-payout
title: Anyone delists before migration and fixes the payout at zero.
severity: High
seam: boundary×invariant
path: any caller → delist(share) before LBPStrategy.migrate → openRedemption(share) → payoutPerShare = 0 → migrate fails into its catch branch → the whole raise goes to the halted treasury → holders redeem for 0
proof: Use the fork-test numbers. SUPPLY = 10_000e18. The treasury adopts its charter before migration with navFloorPerShare = 0.5e6 and holds 0 tUSDC. Before migrate, every share is in LBPStrategy or the CCA, and no position is registered. So outstandingShares = 10_000e18 - 0 - 0 = 1e22, and navPerShare = (navOf(T)=0 + 0) * 1e18 / 1e22 = 0. 0 < 5e5, so delist() passes with REASON_NAV_FLOOR. DelistingHook.halt() sets halted[poolId] = true for a pool that does not exist yet. markDelisted(T) halts T. Next, openRedemption(): the charter assets hold 0. _closePositions has no ids. burn(0). sweepToRedemption moves 0, and OZ transferFrom of 0 passes with a 0 allowance. pot = 0, out = 1e22 - 0, so payoutPerShare = 0, and redemptionOpen = true can never be undone. Then LBPStrategy.migrate() → tryMigrate: initialize passes (_beforeInitialize does not check halted), the PositionManager MINT hits _beforeAddLiquidity → PoolIsHalted, and all of tryMigrate reverts. The catch branch sends the raise (about 9_000e6 tUSDC in the fork test) and the 2_000e18 reserve shares to T. T is delisted, so sweepToRedemption can run only from the market, and the market cannot call it again (openRedemption reverts AlreadySet). Bidders claim 8_000e18 shares and redeem them for 8_000e18 * 0 / 1e18 = 0. Holders lose 100% of the raise. The attacker can run delist + openRedemption at any block from listing until migrate, even before bids arrive.
description: Anyone can delist the agent before migration and open redemption with an empty pot, so holders get zero and the raise stays in the treasury.
fix: In `delist` and `openRedemption`, revert until the share pool has a price and the market holds its pool position.

---

FINDING | contract: VouchMarket | function: list | bug_class: unvalidated-treasury-listing | group_key: VouchMarket | list | unvalidated-treasury-listing
title: A sponsor lists a second share against another agent's treasury.
severity: High
boundary: ListingParams.treasury, which the caller supplies to list()
assumption: each listing's treasury backs only that listing's shares, and the sponsor cannot reach the treasury
actual: list() accepts any treasury address, so a second share B can point at the live treasury T of agent A. delist(B) and openRedemption(B) then act on T.
path: attacker → list(B, treasury=T, huge supply, tiny floor price) → bids for all of B in its CCA → delist(B) (NAV of B is below T's floor) → markDelisted(T) halts A forever → openRedemption(B) sweeps T's quote into B's pot → attacker redeems B
proof: T holds Q = 1_000_000e6 tUSDC and approved CharterSettlement (as in _adoptCharter). T holds no charter asset, or T's guardian liquidates it after T is marked delisted. T's charter has navFloorPerShare = 0.5e6. The attacker lists B with p.treasury = T, totalSupply = 1e7 shares (1e25), a minimal floor price and a small reservedForLP, and buys nearly all of B in B's auction at the floor price. NAV of B = (navOf(T)=1e12 + ~0) * 1e18 / ~1e25 ≈ 1e5 < 5e5, so delist(B) passes for any caller. The attacker can also delist(B) right after list(), because outstanding(B) is then the full 1e25. markDelisted(T) sets delisted[T] = halted[T] = true, and resume() reverts from then on, so agent A can never trade again. openRedemption(B): pot = 1e12 (all of T's quote), out ≈ 1e25, so payoutPerShare = 1e12 * 1e18 / 1e25 = 1e5. The attacker redeems ~1e25 B shares for ~1e25 * 1e5 / 1e18 = ~1e12, which is all of T's quote. A's holders then find navOf(T) ≈ 0. The attacker pays only B's auction cost, which goes to T and then into the same pot. The cheapest variant (list + delist, gas only) halts any agent's treasury for good.
description: The `list` function accepts any treasury, so an attacker lists a second share against a live treasury, delists it and redeems that treasury's quote tokens.
fix: Record one share for each treasury and let only the treasury itself start its listing.

---

FINDING | contract: VouchMarket | function: registerPosition | bug_class: position-cap-filled-by-junk | group_key: VouchMarket | registerPosition | position-cap-filled-by-junk
title: Junk positions fill the position cap and lock the real pool position.
severity: High
boundary: registerPosition(share, tokenId) with MAX_POSITIONS = 4
assumption: only the positions that LBPStrategy minted to the market can be registered
actual: PositionManager._mint uses ERC721 _mint with no receiver check, so anyone can mint a share-pool position with owner = VouchMarket. registerPosition checks only the owner and the pool id, so four junk ids fill the cap and the real LBPStrategy position can never be registered.
path: attacker contract, in one transaction: LBPStrategy.migrate(auction) (anyone may call it at migrationBlock) → PositionManager MINT_POSITION ×4 into the share pool, owner = market, liquidity = 1, range out of price (paid with a few wei of tUSDC or shares) → market.registerPosition ×4 → the real full-range position id gets InvalidPosition → delist(share)
proof: Illustrative fork-like numbers: raise 9_000e6, clearing price ≈ 1.125e6 per share, lpRate 50%. The full-range LP position holds 2_250e6 tUSDC + 2_000e18 shares. The treasury holds 6_750e6. Sold shares = 8_000e18. Honest NAV = (6_750e6 + 2_250e6) * 1e18 / 8_000e18 = 1.125e6. With the real position unregistered, poolPositionAmounts returns ~0, so outstanding = 10_000e18 - 0 - ~0 and NAV = 6_750e6 * 1e18 / 1e22 = 0.675e6. That is below the fork-test floor 0.97 * 1.125e6 ≈ 1.09e6, so anyone delists. openRedemption: _closePositions burns only the 4 junk ids. The real NFT stays owned by the market, and no function burns it, so its 2_250e6 tUSDC is locked forever. Its 2_000e18 shares stay in totalSupply, so out = 10_000e18 and payoutPerShare = 6_750e6 * 1e18 / 1e22 = 0.675e6. Holders get 8_000 * 0.675 = 5_400e6 instead of 9_000e6 (40% loss), and 1_350e6 more stays in the market with no claimant. Each junk position costs ≤ 2 wei: Position.update needs liquidity ≥ 1, and getAmountXDelta(…, 1, roundUp) = 1.
description: Any caller can register four tiny positions that an attacker minted to the market, so the market never registers or closes the real pool position.
fix: Register positions only inside a market function that calls `migrate` and records the token ids minted in that call.

---

FINDING | contract: VouchMarket | function: outstandingShares | bug_class: unsold-shares-counted-outstanding | group_key: VouchMarket | outstandingShares | unsold-shares-counted-outstanding
title: Unsold auction shares count as outstanding shares.
severity: High
seam: boundary×invariant
path: auction sells only part of its supply → unsold shares stay in the CCA until the treasury (TOKENS_RECIPIENT, the only allowed caller) calls sweepUnsoldTokens → outstandingShares and openRedemption count them → NAV per share falls → anyone delists; at openRedemption the pot is split over shares that nobody will redeem
proof: SUPPLY 10_000e18, reserve 2_000e18, auction 8_000e18. Bids buy only 4_000e18 at 1e6, so the raise is 4_000e6. lpRate 50%: the position holds 2_000e6 + 2_000e18 shares, and the treasury gets 2_000e6. 4_000e18 unsold stay in the CCA (CCA.sweepUnsoldTokens: msg.sender must be TOKENS_RECIPIENT = treasury). True NAV = 4_000e6 * 1e18 / 4_000e18 = 1e6. Computed: out = 10_000e18 - 0 - 2_000e18 = 8_000e18, so NAV = 4_000e6 * 1e18 / 8_000e18 = 0.5e6. With the fork-test floor of 0.97e6, anyone calls delist (or does migrate + delist in one transaction before the treasury sweeps). openRedemption: pot = 4_000e6, the 2_000e18 pool shares are burned, out = 8_000e18 - 0 = 8_000e18, so payoutPerShare = 0.5e6. The 4_000e18 sold shares redeem for 2_000e6. The treasury later sweeps the 4_000e18 unsold shares (it cannot redeem them), so 2_000e6 stays in VouchMarket with no claimant. If the treasury account can transfer the swept shares, the agent's friend redeems them and takes the 2_000e6. The agent controls the sweep, so a malicious agent picks this outcome.
description: The market counts unsold shares in the auction as outstanding, so anyone can delist a healthy agent and holders get a smaller payout.
fix: Subtract the auction's unsold amount from outstanding shares in `outstandingShares` and `openRedemption` until the treasury sweeps it.

---

FINDING | contract: CharterSettlement | function: liquidate | bug_class: dust-blocks-redemption | group_key: CharterSettlement | liquidate | dust-blocks-redemption
title: One wei of a charter asset blocks redemption forever.
severity: Medium
seam: three-way (boundary × precision × invariant)
boundary: VouchMarket.openRedemption requires balanceOf(treasury) == 0 for every charter asset, and liquidate() must sell the whole balance
assumption: the guardian can always sell any balance to zero
actual: a dust balance swaps to amountOut = 0, and _swap reverts on amountOut == 0. Slightly larger dust fails the band check because the integer output rounds down.
path: attacker → IERC20(tNVDA).transfer(delistedTreasury, 1) → guardian liquidate() reverts → openRedemption reverts NotLiquidated for every caller, every time
proof: Pool fee 500. v4 SwapMath exact-in with amountRemaining = 1: amountRemainingLessFee = mulDiv(1, 999_500, 1e6) = 0, so sqrtPriceNext = current, amountOut = 0, feeAmount = 1. The delta is (-1, 0). unlockCallback returns (paid=1, received=0), and _swap hits `if (amountOut == 0 || …) revert InsufficientOutput(0, 0)`. Larger dust: 1e10 wei at refPrice 150e6 gives ideal output 1.499 units, and the pool pays 1. execPrice = 1 * 1e18 / 1e10 = 100e6 < 150e6 * (10_000 - 300) / 10_000 = 145.5e6, so the swap reverts PriceOutOfBand. Any dust below ~6.7e11 wei (≈ $0.0001) fails one of the two checks. liquidate() always reads the full balanceOf, so the guardian cannot sell a different amount, and no in-scope path moves the dust. The attacker needs only 1 wei of the asset (for example, from a quote-only LP range in the StockPoolHook pool that the keeper's swaps cross, since anyone may add liquidity) and can repeat the transfer before each openRedemption.
description: Anyone can send 1 wei of a charter asset to a delisted treasury, so `liquidate` gets zero output and `openRedemption` reverts for every caller.
fix: Let `openRedemption` accept a charter asset balance whose value at the reporter's price is below a set dust limit.

---

FINDING | contract: VouchMarket | function: openRedemption | bug_class: payout-per-share-precision-loss | group_key: VouchMarket | openRedemption | payout-per-share-precision-loss
title: The payout per share drops fractions of a quote unit.
severity: Low
proof: payoutPerShare = pot * 1e18 / out. Its unit is quote base units for each whole 18-decimal share, so a 6-decimal quote keeps only whole micro-USDC for each share, and the truncation loses up to 1 unit for each whole share. Example: supply 1e9 shares (out = 1e27), pot after a crash = 1_500e6. payoutPerShare = 1.5e9 * 1e18 / 1e27 = 1.5, which truncates to 1. Holders redeem 1e27 * 1 / 1e18 = 1_000e6 in total, and 500e6 (33% of the pot) stays in VouchMarket with no claimant. totalSupply is a uint128 the sponsor chooses, with no lower or upper bound. navPerShare uses the same scale, so the floor check also loses up to 1 unit.
description: The payout per share keeps only whole quote units, so holders of a large share supply lose up to one quote unit per share.
fix: Store `pot` and `out` at `openRedemption` and pay `amount * pot / out` in `redeem`.

---

FINDING | contract: VouchMarket | function: navPerShare | bug_class: zero-outstanding-locks-pot | group_key: VouchMarket | navPerShare | zero-outstanding-locks-pot
title: Zero outstanding shares let anyone delist and lock the treasury quote.
severity: Low
seam: boundary×invariant
path: failed IPO (no bids, or requiredCurrencyRaised not met) → the treasury sweeps the unsold supply, and the migrate catch branch returns the reserve → the treasury holds the whole supply → outstandingShares = 0 → navPerShare returns 0 → anyone delists → openRedemption sweeps the treasury's quote with payoutPerShare = 0
proof: T holds 10_000e6 of its own tUSDC, has charter floor 0.5e6, and approved settlement. The auction does not graduate: CCA.sweepCurrency sweeps 0, tryMigrate fails, and the catch branch sends the 2_000e18 reserve to T. T calls sweepUnsoldTokens and gets TOTAL_SUPPLY 8_000e18. Now held = 10_000e18 = supply, so outstandingShares = 0 and navPerShare returns 0. 0 < 5e5, so any caller can delist. openRedemption: pot = 10_000e6, out = 1e22 - 1e22 = 0, and payoutPerShare = 0. No share can redeem a payout, and no function returns the pot, so 10_000e6 is locked in VouchMarket.
description: When no share is outstanding, `navPerShare` returns 0, so anyone can delist and lock the treasury's quote in the market.
fix: Make `delist` revert when no share is outstanding, and make `openRedemption` revert when `out` is 0.

---

LEAD | contract: CharterSettlement | function: _check | bug_class: fixed-window-daily-limit | group_key: CharterSettlement | _check | fixed-window-daily-limit
code_smells: The daily limit uses the key `block.timestamp / 1 days`, which is a calendar day in UTC. The limit resets at 00:00 UTC.
description: An agent can spend dailyLimitQuote (5_000e6) at 23:59:59 UTC and again at 00:00:00 UTC, which is twice the limit in two seconds. This can be the intended design, so we did not report it as a finding.

LEAD | contract: VouchMarket | function: redeem | bug_class: treasury-share-over-redemption | group_key: VouchMarket | redeem | treasury-share-over-redemption
code_smells: openRedemption takes the treasury's shares out of `out`, but redeem does not limit the total payout to `pot`. Shares that leave the treasury later (for example, unsold shares swept after openRedemption) can redeem from the same pot.
description: If the treasury account can transfer shares, a receiver of 400e18 treasury shares takes 400e6 from a 600e6 pot, and the last holders cannot redeem. We did not confirm that the real treasury account allows such a transfer (the fork-test ContractAccount does).

LEAD | contract: CharterSettlement | function: navOf | bug_class: nav-uses-stale-price | group_key: CharterSettlement | navOf | nav-uses-stale-price
code_smells: navOf reads feed.priceOf(a).price and does not check `stale` or `maxPriceAge`. VouchMarket.delist uses this value for the floor test.
description: The delist floor test can use a price that the reporter marked stale or that is older than the charter accepts. We did not find a path where an attacker controls that price.

LEAD | contract: VouchMarket | function: registerPosition | bug_class: registration-after-redemption | group_key: VouchMarket | registerPosition | registration-after-redemption
code_smells: registerPosition does not check `redemptionOpen`, and openRedemption deletes _positions and can run only once.
description: A position registered after openRedemption is never closed, so its quote and shares stay in the market. We did not find a path where an attacker forces a late registration other than the junk-position finding.

## Audit pass 3, agent 2: access control, trust gaps, periphery

Source reviewed: bundle-2.md, plus the current contracts/src/VouchMarket.sol. The current file adds burnUnsold(), sets tokensRecipient = address(this), and calls burnUnsold() at the start of delist(). Out-of-scope context read: LBPStrategy v3.3.0 (migrate, tryMigrate, PositionPlanner.resolve), CCA sweepUnsoldTokens and ConstantsLib, v4-periphery PositionManager._mint, test/fork/AgentIPOFork.t.sol, and test/utils/ContractAccount.t.sol.

Every item below holds for the current VouchMarket.sol unless the item says otherwise. Each proof gives the code-level reason and example numbers. None is a step-by-step exploit script.

Trust-model checks, summary:
- Sponsor must not withdraw a treasury: violated by F-1.
- Guardian must not take funds: no direct path found. Lead L-4 covers keeper collusion during liquidate.
- Public entry points: registerPosition is misusable (F-2), openRedemption can be blocked (F-3), delist can be forced early (F-5), and redeem has a lead (L-2). burnUnsold is clean: only the market is TOKENS_RECIPIENT, so only the market can call CCA.sweepUnsoldTokens, and l.unsoldBurned is set before the external call. No outside caller can make burnUnsold, and so delist, revert after endBlock.

---

FINDING | contract: VouchMarket | function: list | bug_class: unbound-treasury-listing | group_key: VouchMarket | list | unbound-treasury-listing
severity: High
title: A sponsor can list a share against another agent's treasury.
root_cause: list() accepts any p.treasury, with no check that the treasury agrees or that no other listing uses it. CharterSettlement.markDelisted and sweepToRedemption act on the treasury address alone, so a second listing controls the first agent's treasury.
guard_gap: list() rejects a reused p.node (shareOfNode) but has no equivalent check for p.treasury. CharterSettlement binds the treasury to msg.sender in adoptCharter and trade, but VouchMarket lets msg.sender name any treasury.
proof: |
  Reasoning: navPerShare(share) = (navOf(treasury) + poolQuote) * 1e18 / outstanding, and the lister chooses outstanding through totalSupply. A second listing on treasury T with totalSupply 1e25 (below the CCA cap of 2^100) has navPerShare = navOf(T) * 1e18 / 1e25. With navOf(T) = 4,500e6, that is about 450. The fork-test floor is 0.5e6, so the NAV-floor branch of delist() accepts the second listing. delist() then calls settlement.markDelisted(T), which halts T for good. resume() reverts for a delisted treasury.
  After that, openRedemption(second share) calls sweepToRedemption(T) and credits T's whole quote balance to the second share's holders. Their payoutPerShare = pot * 1e18 / (second supply - balance of T). The real agent's holders get no share of that pot, and their own later openRedemption sweeps an empty treasury.
  Effect: the lister of the second share decides where T's quote goes. The brief's rule says a sponsor must never withdraw a treasury.
description: Any sponsor can list a share with another agent's treasury, so that sponsor's holders receive the treasury's quote token at redemption.
fix: In list(), revert when p.treasury already has a listing (add mapping treasury => share), and require msg.sender == p.treasury or an approval that the treasury sets.

---

FINDING | contract: VouchMarket | function: registerPosition | bug_class: position-slot-squatting | group_key: VouchMarket | registerPosition | position-slot-squatting
severity: High
title: Any caller can fill the four position slots with dust positions.
root_cause: registerPosition() is open to all callers and accepts any position that the market owns in the share pool, up to MAX_POSITIONS = 4. PositionManager lets anyone mint a position with owner = VouchMarket (MINT_POSITION takes an owner and uses non-safe _mint).
guard_gap: The NatSpec says the function records the position "LBPStrategy minted to this market at migration", but the code checks only ownerOf == market and the pool id. It does not check who minted the position, its range, or its liquidity.
proof: |
  LBPStrategy.migrate is permissionless. With empty positionDefinitions it mints exactly one full-range position to VouchMarket (PositionPlanner.resolve, the full-range fallback). Four positions with liquidity = 1 in the same pool, minted to VouchMarket, each pass every check in registerPosition. After they are registered, _positions[share].length == 4, and registerPosition(share, realId) reverts InvalidPosition. No function removes a registered id.
  Example from the fork-test parameters: raise of about 9,000e6, lpRateMps 50%, 2,000e18 reserved shares, and about 8,000e18 shares sold.
  - Intended NAV: (4,500 treasury + 4,500 position quote) / 8,000 = 1.125 tUSDC per share.
  - With the real position unregistered: NAV = 4,500 / (8,000 + 2,000) = 0.45, below the test's starting floor of 0.5e6.
  - At openRedemption, _closePositions burns only the dust ids. The real NFT, holding about 4,500 tUSDC and 2,000 shares, stays with VouchMarket, and no function can burn it, so that quote is locked for good.
  - payoutPerShare = 4,500e6 * 1e18 / 10,000e18, so 0.45 instead of 1.125.
description: Any caller can register four dust positions first, so the market never counts or closes the LBP position, and that position's quote stays locked.
fix: Register the LBP position inside the listing flow (for example, read the new token id from PositionManager after migrate, or require msg.sender == lbpStrategy). Also add a minimum liquidity, or let an id be replaced when liquidity is 0.

---

FINDING | contract: VouchMarket | function: openRedemption | bug_class: dust-blocks-redemption | group_key: VouchMarket | openRedemption | dust-blocks-redemption
severity: Medium
title: A dust transfer of a charter asset blocks openRedemption.
root_cause: openRedemption() requires balanceOf(treasury) == 0 for every charter asset, but CharterSettlement.liquidate() reverts when the swap output is 0 or the price is outside the band. So a small balance that any holder sends to the treasury can never be liquidated.
guard_gap: liquidate() is limited to the guardian, but the live balance that openRedemption reads can be changed by any token holder through ERC20.transfer.
proof: |
  After the guardian liquidates, tNVDA.balanceOf(T) == 0. A transfer of 1 wei of tNVDA to T makes openRedemption revert NotLiquidated(tNVDA).
  liquidate(T, tNVDA, 0) then swaps amountIn = 1. With fee 500, v4 computes amountRemainingLessFee = 1 * (1e6 - 500) / 1e6 = 0, so amountOut = 0, and _swap reverts InsufficientOutput(0, 0).
  Larger dust also fails the band check. For 1e9 wei at 150e6 per 1e18, the output is 0. Any amount whose output rounds below refPrice * (1 - band) reverts PriceOutOfBand.
  Inside the protocol, nothing else moves a charter asset out of a halted treasury. Only the treasury's own governance can move it. Each new dust transfer before openRedemption restores the block. F-4 shows that any address can obtain stock tokens.
description: Any holder of a charter asset can send a small amount to a delisted treasury, so openRedemption reverts and holders cannot redeem.
fix: In liquidate(), set a liquidated[treasury][asset] flag, and in openRedemption() check that flag instead of a zero live balance. Leave sub-dust balances in the treasury.

---

FINDING | contract: CharterSettlement | function: adoptCharter | bug_class: permissionless-charter-swap-access | group_key: CharterSettlement | adoptCharter | permissionless-charter-swap-access
severity: Medium
title: Any address can adopt a charter and swap in stock pools.
root_cause: adoptCharter() accepts any msg.sender as a treasury, and StockPoolHook._beforeSwap allows every swap whose sender is the settlement. So the hook's rule "only charter-bound agent treasuries and the keeper swap" does not limit who swaps.
guard_gap: The fork test checks that an outside router swap reverts SwapNotAllowed. The same outsider passes when it calls settlement.trade after its own adoptCharter, because the charter limits (maxTradeQuote, dailyLimitQuote, band) are all chosen by that outsider.
proof: |
  Seams: access (open charter adoption) × economics (agent trades rely only on the band, and the fork test uses minAmountOut = 0).
  Example on the fork-test tNVDA pool (full range, 10,000 tNVDA / 1,500,000 tUSDC, fee 0.05%), with a guardian-approved buy of 30,000 tUSDC and bandBpsClosed 300:
  - Fair fill: 196.08 tNVDA, average price 153.0.
  - If an outside charter holder buys about 7,407 tUSDC of tNVDA first, the victim's average price rises to 154.5, which is still inside the 3% band. The victim gets 194.18 tNVDA, about 285 tUSDC less.
  - When the outside party sells back its 49.14 tNVDA, it receives about 7,700 tUSDC. That is about 285 tUSDC net, less about 8 tUSDC in fees.
  The same open path also supplies the stock dust that F-3 needs.
description: Any address can adopt its own charter, so it can trade in stock pools and move the price against agent trades within their band.
fix: Restrict adoptCharter() to treasuries that the registrar or VouchMarket registered, for example by requiring an allowlist entry set at listing.

---

FINDING | contract: VouchMarket | function: delist | bug_class: premigration-nav-floor-delist | group_key: VouchMarket | delist | premigration-nav-floor-delist
severity: Medium
title: Anyone can delist an agent before its IPO raise reaches the treasury.
root_cause: delist() compares navPerShare with the charter floor at any time, but before LBPStrategy.migrate the raise sits in the auction and the strategy, so navOf(treasury) excludes it and navPerShare is close to 0.
guard_gap: The current tree adds burnUnsold() to delist(), which blocks delisting before endBlock. It does not block the window from endBlock until migrate. The bundle version has no time check at all.
proof: |
  Precondition: the treasury adopted its charter, with navFloorPerShare > 0, before migration.
  After endBlock and before migrate: no positions are registered, so poolQuote = 0. outstanding = totalSupply - unsold burned, about 8,000e18 in the fork test. navOf(T) is 0 or seed capital only, so navPerShare is about 0 < 0.5e6, and the NAV-floor branch passes for any caller.
  delist() halts the share pool id through DelistingHook.halt and marks T delisted. In the next LBPStrategy.migrate, initialize succeeds but MINT_POSITION reverts PoolIsHalted in _beforeAddLiquidity. migrate catches the revert and sends the raise and reserves to T.
  Result: no share pool exists, trading in T stops for good, and holders can only redeem.
description: Any caller can delist an agent after its auction ends and before migration, because the treasury does not yet hold the raise.
fix: In delist(), skip the NAV-floor branch until the listing's migration completed (for example, require at least one registered position or a recorded migration), and let only the guardian delist before that.

---

FINDING | contract: VouchMarket | function: list | bug_class: unverified-ens-node | group_key: VouchMarket | list | unverified-ens-node
severity: Medium
title: Any caller can take an ENS node that it does not own.
root_cause: list() accepts any p.node and p.ensName and does not check ENS ownership of the node, and shareOfNode has no release path.
guard_gap: The repository has ENS readers (ENSv2ReaderLib, AddrTimelockGuard), but list() uses neither of them.
proof: list() with node = the namehash of "ai-bull.vouchmarket.eth" from any sender sets shareOfNode[node]. The real agent's later list() reverts NodeTaken(node), and no function clears the entry. AgentListed also emits the caller-chosen ensName for indexers.
description: Any caller can list under another agent's ENS node, so the real agent cannot list under its own name.
fix: In list(), require that msg.sender, or p.treasury, is the ENS owner or resolved address of p.node, through the existing ENSv2 reader.

---

LEAD | contract: VouchMarket | function: navPerShare | bug_class: spot-price-nav-floor | group_key: VouchMarket | navPerShare | spot-price-nav-floor
code_smells: poolPositionAmounts() reads slot0 of the share pool, and delist() is open to all callers when navPerShare < floor.
description: A trade in the share pool before delist changes the position's quote and share split, so a caller can move navPerShare across the floor in one transaction. The move is bounded by the gap between the pool price and NAV, and we did not compute a case where it decides the outcome.

LEAD | contract: VouchMarket | function: redeem | bug_class: treasury-redeem-by-transfer | group_key: VouchMarket | redeem | treasury-redeem-by-transfer
code_smells: openRedemption() leaves balanceOf(treasury) out of the payout base, but redeem() blocks only msg.sender == treasury. LBPStrategy sends unused reserves, and all reserves when migration fails, to the treasury.
description: If the treasury moves its shares to another address after openRedemption, that address redeems from a pot that did not include those shares, and the last holders go unpaid. We did not confirm that a governed treasury can move shares.

LEAD | contract: CharterSettlement | function: sweepToRedemption | bug_class: sweep-needs-treasury-allowance | group_key: CharterSettlement | sweepToRedemption | sweep-needs-treasury-allowance
code_smells: The sweep uses safeTransferFrom(treasury, ...), which needs the treasury's quote allowance to be at least its balance.
description: If the treasury lowers its quote allowance to the settlement, openRedemption reverts for that listing. We did not confirm that the agent can change the allowance inside its charter.

LEAD | contract: StockPoolHook | function: keeperSwap | bug_class: unbounded-keeper-swap | group_key: StockPoolHook | keeperSwap | unbounded-keeper-swap
code_smells: keeperSwap has no size or price limit and skips _beforeSwap. The brief's trust model does not name the keeper. liquidate() and approveTrade() accept minAmountOut = 0 and rely only on the band (up to MAX_BAND_BPS = 2,000).
description: A keeper that moves the pool to the band edge before a guardian liquidation keeps up to the band, at most 20%, of the liquidated value. We did not confirm whether the keeper is a trusted role.

---

Parts not done: none. Proofs give the code-level reason and example numbers, as the parent asked. They are not step-by-step exploit scripts.

## Agent 3 output: economic security, asymmetry, first principles

Scope read: bundle-3.md (all in-scope source), LBPStrategy v3.3.0, CCA v2.1.0 (sweepUnsoldTokens, supply and floor limits), v4 PositionManager (_mint, transferFrom), the fork test, spec/2026-12-04-c1-plan-v3-interfaces.md, packages/governed/src/charterPolicy.ts and treasury.ts, packages/fleet/scripts/gate1.ts. Intended flow per gate1: IPO, migrate, then the sponsor adopts the charter and approves the settlement for 2^255 of tUSDC and of each stock. The treasury policy grants no `transfer` and no call to the CCA.

5 findings, 9 leads.

---

FINDING | contract: VouchMarket | function: list | bug_class: shared-treasury-listing | group_key: VouchMarket | list | shared-treasury-listing
title: A second listing can name another agent's treasury and take its quote balance.
severity: Critical
path: attacker → VouchMarket.list(p.treasury = X, the treasury of live agent A) → delist(B) (NAV of B reads X's NAV over B's supply) → CharterSettlement.markDelisted(X) halts X for good → openRedemption(B) → sweepToRedemption(X) moves all of X's tUSDC into B's pot → attacker redeems B
pair_or_branch: list (writes `_listings[share].treasury`, no uniqueness, no consent) vs delist/openRedemption (act on `l.treasury`, which CharterSettlement keys per treasury, not per listing)
asymmetry: CharterSettlement keeps one `delisted` flag and one quote balance per treasury, but VouchMarket lets any number of listings point at one treasury, and each listing computes its own NAV and its own pot.
assumption: one treasury backs exactly one listing, and the caller of `list` speaks for the treasury.
violation: `list` checks only `p.treasury != address(0)` and a fresh `node`; anyone can pass the address of an existing agent treasury.
proof:
  Victim: treasury X, charter navFloorPerShare = 0.5e6, X holds 10,000e6 tUSDC and no stock (for example just after the IPO, before the agent trades; gate1 approves the settlement for 2^255 tUSDC, so the sweep pulls without limit).
  1. Attacker calls list(B): treasury = X, totalSupply = 1e24 (1,000,000 shares; CCA MAX_TOTAL_SUPPLY = 2^100 ≈ 1.27e30), reservedForLP = 1e18, floorPrice just above CCA MIN_FLOOR_PRICE = 2^32+1 (about 5.4e-20 quote wei per share wei), short auction, requiredCurrencyRaised = 0, lpRateMps = 1. Nothing in list, LBPStrategy.initializeDistribution or the CCA rejects X as tokensRecipient / recipient.
  2. Attacker is the only bidder and buys the whole auction supply (about 1e24 - 1e18 share wei) for well under 1 tUSDC, then calls claimTokens at claimBlock.
  3. Same transaction: delist(B). poolPositionAmounts(B) ≈ (0,0); outstandingShares(B) = 1e24 - balanceOf_B(X) - inPool ≈ 1e24. navPerShare(B) = navOf(X) * 1e18 / 1e24 = 1e10 * 1e18 / 1e24 = 1e4 (0.01 tUSDC) < 0.5e6, the floor of X's charter, so REASON_NAV_FLOOR passes. markDelisted(X): X is delisted and halted for good (resume reverts on delisted).
  4. Same transaction: openRedemption(B). X holds no charter stock, so the NotLiquidated loop passes; sweepToRedemption(X) moves 10,000e6 to the market; pot = 10,000e6; out ≈ 1e24; payoutPerShare = 1e10 * 1e18 / 1e24 = 1e4.
  5. Same transaction: redeem(B, 1e24 - 1e18) → payout ≈ 1e24 * 1e4 / 1e18 = 1e10 = 10,000 tUSDC to the attacker.
  Attacker cost: gas plus less than 1 tUSDC of bids. Victim A: its treasury is empty and halted; A's holders get only A's pool-position quote. If X holds stock, step 3 alone freezes X; the attacker then calls openRedemption(B) right after the guardian's last liquidate and wins the pot before openRedemption(A), which also needs the guardian to delist A first.
  Step 3 also works in the same transaction as step 1 (outstanding = the whole supply in the CCA and LBPStrategy), so any caller permanently halts any agent's trading for the gas of one listing.
description: Any caller can list a new share with another agent's treasury, delist that treasury through the new share, and redeem the whole treasury balance.
fix: Store `shareOfTreasury[p.treasury]` and revert when it is already set, and require consent from the treasury (for example `msg.sender == p.treasury` or a treasury-signed approval of the sponsor).

---

FINDING | contract: VouchMarket | function: registerPosition | bug_class: position-slot-exhaustion | group_key: VouchMarket | registerPosition | position-slot-exhaustion
title: Anyone fills the four position slots with dust, so the real LP position is lost.
severity: High
path: attacker contract → LBPStrategy.migrate(auction) (permissionless at migrationBlock; mints the full-range LP NFT to VouchMarket) → PositionManager MINT_POSITION ×4 with owner = VouchMarket, liquidity 1, out of range → registerPosition ×4 → the real LP NFT can never be registered
pair_or_branch: bad symmetry: the `MAX_POSITIONS` cap guards a list that any caller can fill; `_closePositions` burns only registered ids
asymmetry: registerPosition accepts any NFT the market owns in the share pool, but the market has no path to close or count an NFT that is not registered.
assumption: the only share-pool NFTs the market owns are the ones LBPStrategy minted, and someone registers those first.
violation: v4 PositionManager `_mint(owner, tokenId)` (PositionManager.sol:364) is a plain mint to any `owner`, so an attacker mints positions straight to the market; the attacker runs migrate itself, so no honest registration comes first.
proof:
  LBPStrategy with empty positionDefinitions mints one full-range position to positionRecipient = VouchMarket (PositionPlanner.resolve: only the full-range fallback).
  Each dust position costs about 1 wei of tUSDC (single-sided range, liquidity 1). After 4 registrations `_positions[share].length >= MAX_POSITIONS`, so registerPosition(real id) reverts InvalidPosition.
  Numbers: supply 12,000, reservedForLP 4,000, 8,000 shares sold at 1.25 → raise 10,000; lpRateMps 5e6 → LP NFT holds 5,000 tUSDC + 4,000 shares; treasury 5,000 tUSDC.
  Correct NAV per share = (5,000 + 5,000) / 8,000 = 1.25.
  With dust registered: inPool ≈ 0, outstanding = 12,000 → navPerShare = 5,000 / 12,000 = 0.4167.
  openRedemption: pot = 5,000 (LP NFT not closed); out = 12,000 (the 4,000 shares in the unregistered position still count) → payoutPerShare = 0.4167. Bidders redeem 8,000 shares for 3,333 tUSDC instead of 10,000. 5,000 tUSDC stays in the LP NFT forever and 1,667 tUSDC stays in the market forever. Loss to holders: 6,667 tUSDC (66.7%) for about 4 wei and gas.
description: Any caller registers four dust positions first, so the market never counts or closes its real pool position, and holders lose its quote.
fix: Register positions only from the migration itself (for example record the ids minted to the market in the migrate block and reject any other tick range), or remove the cap and refuse positions the LBPStrategy did not mint.

---

FINDING | contract: VouchMarket | function: openRedemption | bug_class: unsold-shares-counted-outstanding | group_key: VouchMarket | openRedemption | unsold-shares-counted-outstanding
title: Unsold auction shares count as outstanding, so part of the pot stays locked.
severity: High
path: list sets CCA tokensRecipient = treasury → the auction undersells → unsold shares stay in the CCA (sweepUnsoldTokens: `if (msg.sender != TOKENS_RECIPIENT) revert`, and the treasury policy grants only trade, requestTrade, adoptCharter and approve) → outstandingShares, navPerShare and the `out` of openRedemption count them → payoutPerShare is too low and the rest stays in the market
assumption: every share outside the treasury and the market position belongs to a holder who can redeem it. The spec says unsold shares come back to VouchMarket through `burnUnsold(share)`; the code has no such function.
violation: unsold shares sit in the CCA, nobody can redeem them, and the treasury account cannot call `sweepUnsoldTokens`.
proof:
  supply 10,000; reservedForLP 2,000; auction 8,000; only 4,000 sold at 1.00 → raise 4,000; lpRateMps 5e6 → LP 2,000 tUSDC + 2,000 shares; treasury 2,000 tUSDC; 4,000 unsold shares stay in the CCA.
  outstandingShares = 10,000 - 0 - 2,000 = 8,000 → navPerShare = (2,000 + 2,000) / 8,000 = 0.50 (true value 1.00).
  openRedemption: pot = 4,000; burn 2,000 pool shares → totalSupply 8,000; out = 8,000 → payoutPerShare = 0.50.
  Bidders redeem 4,000 shares → 2,000 tUSDC. The other 2,000 tUSDC (50% of the pot) stays in VouchMarket with no exit.
description: The market counts unsold auction shares as holder shares, so redeemers get too little and the rest of the pot stays in the market forever.
fix: Make VouchMarket the CCA `tokensRecipient` and add the specified `burnUnsold(share)` (sweep and burn), and call it from `delist` and `openRedemption`.

---

FINDING | contract: VouchMarket | function: openRedemption | bug_class: dust-donation-blocks-redemption | group_key: VouchMarket | openRedemption | dust-donation-blocks-redemption
title: One wei of a charter stock blocks redemption.
severity: Medium
path: guardian liquidates asset A → attacker transfers 1 wei of A to the treasury → openRedemption reverts NotLiquidated(A) → guardian liquidate(A) reverts InsufficientOutput (output 0) → repeat
pair_or_branch: openRedemption precondition (any `balanceOf(asset) != 0` reverts) vs liquidate (sells the whole balance and reverts when `amountOut == 0` or the price is outside the band)
asymmetry: openRedemption demands an exact zero balance, but liquidate cannot reach zero for a balance too small to give one quote unit inside the band, and the treasury policy grants no `transfer`.
proof:
  tNVDA (18 decimals) at refPrice 150e6. Donation of 1 wei: v4 exact-in swap with fee 500 → amountRemainingLessFee = 1 * 999,500 / 1e6 = 0 → output 0 → `revert InsufficientOutput(0, 0)`.
  Donation of 7e9 wei: output = floor(7e9 * 150e6 / 1e18) = 1 → execPrice = 1e18 / 7e9 = 1.43e8 < 150e6 * 9,700 / 10,000 = 1.455e8 → PriceOutOfBand.
  So a donation below about 1e11 wei blocks openRedemption, and no other path removes stock from a delisted treasury. The attacker gets the wei from an LP position in the stock pool that a guardian or keeper sell crosses ("anyone may provide liquidity"). A rescuer must donate enough stock to sell inside the band and the guardian must liquidate again; the attacker repeats between the guardian's liquidate and the separate openRedemption transaction. With several assets the window is open from the first liquidation.
description: An attacker sends one wei of a charter stock to a delisted treasury, so openRedemption reverts and liquidate cannot sell the dust.
fix: In openRedemption, ignore an asset whose balance is worth less than one quote unit at the feed price, instead of a strict zero check.

---

FINDING | contract: VouchMarket | function: delist | bug_class: delist-before-ipo-settles | group_key: VouchMarket | delist | delist-before-ipo-settles
title: Anyone delists an agent during its IPO, and the raise stays in the treasury.
severity: Medium (needs the charter adopted before migration; gate1 adopts it after, but no code stops the earlier order)
path: treasury adopts charter (floor > 0) → list → during the auction anyone calls delist (NAV = 0) → anyone calls openRedemption (pot 0, payoutPerShare 0, redemptionOpen = true) → migrate later: the LP mint hits beforeAddLiquidity PoolIsHalted → LBPStrategy catch sends the raise and reserves to the halted treasury → no second sweep
assumption: navPerShare is meaningful whenever a listing exists.
violation: before migration the raise is in the CCA and LBPStrategy, so navOf(treasury) = 0 and outstanding = the whole supply.
proof:
  supply 10,000; floor 0.5e6. During the auction: poolPositionAmounts = (0,0); outstandingShares = 10,000e18; navPerShare = 0 < 0.5e6 → delist passes (REASON_NAV_FLOOR), DelistingHook.halt marks the pool id, markDelisted(treasury).
  openRedemption in the same transaction: no stock held → passes; sweep moves 0; pot = 0; payoutPerShare = 0; redemptionOpen = true.
  migrate after endBlock: tryMigrate reverts at the LP mint (pool halted); the catch sends the 10,000 tUSDC raise to the treasury. openRedemption cannot run again (AlreadySet), the treasury is halted and has no transfer grant, so every bidder redeems for 0 and the 10,000 tUSDC stays in the treasury.
  The same gap exists between migrate and registerPosition: a caller who runs migrate then delist in one transaction sees navPerShare = treasury NAV / (sold + pool shares).
description: Any caller delists a listing before migration because its NAV reads zero, and an early openRedemption fixes the payout at zero.
fix: Allow the REASON_NAV_FLOOR path only after migration, for example `if (_positions[share].length == 0) revert` before the floor check, and refuse openRedemption until migration ran.

---

LEAD | contract: VouchMarket | function: navPerShare | bug_class: spot-price-nav | group_key: VouchMarket | navPerShare | spot-price-nav
code_smells: poolPositionAmounts reads the share pool `getSlot0` price; delist is open to any caller on that value; after delist the pool halts, so the moved price and the position mix stay in the pot. With T = treasury NAV, L = position liquidity, H = shares outside the treasury, u = √price: N(u) = (T + L·u)/(H − L/u), minimum where pool price = N. Example: T 5,000, L 4,472, H 12,000, price 2.0 → N 1.2814; a holder who sells down to price 1.25 gets N = 1.25 (−2.4%) and exits above NAV before the halt.
description: A holder can sell into the share pool and delist in one transaction, but the drop stops where the pool price equals NAV. We did not find a floor setting where the drop is large.

LEAD | contract: VouchMarket | function: redeem | bug_class: commingled-redemption-pot | group_key: VouchMarket | redeem | commingled-redemption-pot
code_smells: redeem pays `amount * payoutPerShare` from one tUSDC balance for all listings, with no remaining pot per listing; `out` excludes treasury shares at the snapshot only.
description: Redeem pays every listing from one balance, so a share that becomes redeemable after the snapshot takes another listing's pot. The treasury policy grants no transfer today, so we did not find that holder.

LEAD | contract: CharterSettlement | function: sweepToRedemption | bug_class: redemption-needs-live-allowance | group_key: CharterSettlement | sweepToRedemption | redemption-needs-live-allowance
code_smells: sweepToRedemption and liquidate pull with transferFrom from the treasury; OWNER_ROLE (the sponsor) keeps the `approve` grant (charterPolicy.ts) and can set the settlement allowance to 0; the grant does not appear to fix the spender, so the sponsor may approve its own address (out-of-scope account policy).
description: The sponsor can revoke the treasury allowance, so liquidate and openRedemption revert forever. We did not check whether the account policy fixes the spender of approve.

LEAD | contract: VouchMarket | function: list | bug_class: treasury-not-verified | group_key: VouchMarket | list | treasury-not-verified
code_smells: list accepts any treasury address, including the sponsor's own wallet; LBPStrategy sends the raise and unsold reserves there; with no charter the floor is 0 and the guardian is address(0), so nobody can delist.
description: A sponsor can name its own wallet as the treasury and keep the raise. The contract has no registry of governed treasuries to check against.

LEAD | contract: VouchMarket | function: list | bug_class: node-not-bound-to-ens | group_key: VouchMarket | list | node-not-bound-to-ens
code_smells: `shareOfNode[p.node]` is set by the first caller with no ENS ownership check and is never cleared; `ensName` is free text.
description: Any caller can list first under another agent's ENS node, so the real listing reverts with NodeTaken forever and buyers see the wrong agent.

LEAD | contract: CharterSettlement | function: navOf | bug_class: nav-ignores-stale-price | group_key: CharterSettlement | navOf | nav-ignores-stale-price
code_smells: navOf uses `feed.priceOf(a).price` with no check of `stale` or `updatedAt`; markStale keeps the last price.
description: NAV keeps an old price after the reporter marks it stale, so delist by floor uses a value that trading refuses. We did not build a profit from it.

LEAD | contract: VouchPriceFeed | function: post | bug_class: out-of-order-price | group_key: VouchPriceFeed | post | out-of-order-price
code_smells: post accepts any `observedAt <= block.timestamp`, also one older than the stored `updatedAt`; several reporters may exist.
description: A late reporter transaction replaces a newer price with an older one, and charters accept it while it is younger than maxPriceAge.

LEAD | contract: CharterSettlement | function: liquidate | bug_class: whole-balance-liquidation | group_key: CharterSettlement | liquidate | whole-balance-liquidation
code_smells: liquidate always sells the whole balance in one swap; no partial amount; the band applies to the average price.
description: A holding that is large for the pool depth sells outside the band, so liquidate reverts and openRedemption stays blocked. We did not measure a real treasury against the seeded depth.

LEAD | contract: CharterSettlement | function: _checkExecution | bug_class: band-value-leak | group_key: CharterSettlement | _checkExecution | band-value-leak
code_smells: any average price inside the band passes; anyone may add liquidity to stock pools; the charter may set a band up to MAX_BAND_BPS = 2,000.
description: An agent or guardian with its own pool liquidity can take part of the band on each trade. Deep seed liquidity limits the price move, so we did not prove a material amount.

## Agent 4 output: execution trace, invariants, flow gaps

Scope: VouchMarket, CharterSettlement, DelistingHook, StockPoolHook, VouchPriceFeed, AgentShare, TestStock, VouchPoolSeeder, DeployMarket.
Out-of-scope context read: LBPStrategy v3.3.0 (initializeDistribution, migrate, tryMigrate catch path), MigratorParams.validate, LiquidityLauncher.distributeToken, CCA v2.1.0 (sweepUnsoldTokens, sweepCurrency, claimTokens, MIN_FLOOR_PRICE, MAX_TOTAL_SUPPLY), v4 PositionManager._mint/_burn, AgentIPOFork.t.sol.

Totals: 5 FINDINGs, 8 LEADs.

---

FINDING | contract: VouchMarket | function: list | bug_class: unbound-treasury-listing | group_key: VouchMarket | list | unbound-treasury-listing
title: Any caller takes a treasury's quote balance through a second listing
severity: Critical
path: attacker → VouchMarket.list(p.treasury = victim T, huge totalSupply) → VouchMarket.delist(fakeShare) → CharterSettlement.markDelisted(T) → VouchMarket.openRedemption(fakeShare) → sweepToRedemption(T) moves all of T's quote into the fake share's pot → attacker buys the fake auction for dust, claims, and calls redeem.
input: p.treasury = any treasury with an adopted charter (navFloorPerShare > 0); p.totalSupply = 1e24; p.reservedForLP = 1; p.floorPrice near CCA MIN_FLOOR_PRICE; p.requiredCurrencyRaised = 0; fresh p.node.
assumption: one treasury backs one listing, and the treasury consents to its listing. list() checks only `p.treasury != address(0)`; it never checks msg.sender against the treasury, never checks for an existing listing of the same treasury, and the sponsor is any msg.sender.
invariant: "a treasury's quote leaves only to the redemption pot of the shares it backs" and "the sponsor must never withdraw the treasury" (trust model).
proof:
  Victim T (from AgentIPOFork): charter navFloorPerShare = 0.5e6, T holds 4_500e6 tUSDC and no charter asset, T approved CharterSettlement for type(uint256).max tUSDC (_adoptCharter does this).
  tx1 (attacker contract, one transaction):
  1. list(p): AgentShare mints 1e24 to the market, launcher pulls it, LBPStrategy puts 1e24-1 in the CCA and 1 in itself, registeredPoolIds(fakePoolId) = auction, so list() succeeds. _listings[fake].treasury = T.
  2. delist(fake): c = charterOf(T). outstandingShares = 1e24 - balanceOf(T)=0 - inPool=0 = 1e24. navPerShare = navOf(T)*1e18/1e24 = 4_500e6*1e18/1e24 = 4_500 (0.0045 USDC) < 500_000 -> REASON_NAV_FLOOR. DelistingHook.halt(fakeKey); settlement.markDelisted(T) -> delisted[T] = halted[T] = true; resume(T) now reverts forever.
  3. openRedemption(fake): charter asset balances of T are 0 -> pass. _closePositions: none. burn(0). sweepToRedemption(T) pulls 4_500e6. pot = 4_500e6, out = 1e24 - 0 = 1e24, payoutPerShare = 4_500e6*1e18/1e24 = 4_500.
  Later: attacker bids 1e6 tUSDC in the fake CCA (sole bidder; clearing price = 1e6/1e24 per wei, above MIN_FLOOR_PRICE = 2^32+1 Q96). migrate() fails in tryMigrate (DelistingHook.beforeAddLiquidity -> PoolIsHalted) and the catch path sends the 1 USDC raise and the 1 reserved share to T. Attacker calls claimTokens -> 1e24-1 shares, then redeem(fake, 1e24-1) -> payout = (1e24-1)*4_500/1e18 = 4_499_999_999 (≈ 4_500 USDC). Cost ≈ 1 USDC + gas.
  If T holds charter stocks, step 3 waits: T is halted for good, so the guardian must liquidate to free any value, and the attacker calls openRedemption(fake) in the same block as liquidate. The real listing's openRedemption then finds T's quote balance at 0.
  The real sponsor of T can run the same steps against its own treasury, which breaks the "sponsor never withdraws the treasury" rule.
description: Any caller lists a fake share against a real treasury, delists it, and takes the treasury's quote balance through openRedemption and redeem.
fix: Make list revert unless the treasury itself calls it or approves the sponsor, and allow one listing for each treasury.

---

FINDING | contract: VouchMarket | function: registerPosition | bug_class: position-slot-griefing | group_key: VouchMarket | registerPosition | position-slot-griefing
title: Dust positions fill MAX_POSITIONS and strand the real pool position
severity: High
path: attacker → LBPStrategy.migrate(auction) (mints the LP position N to the market) → PositionManager.modifyLiquidities(4 × MINT_POSITION in the share pool, owner = market, dust liquidity) → VouchMarket.registerPosition(share, N+1..N+4) → registerPosition(share, N) reverts → LP quote and LP shares stay in an NFT the market can never burn.
input: tokenIds the attacker minted to the market. PositionManager._mint calls solmate ERC721._mint(owner, tokenId) with no onERC721Received check, so any caller can mint a position owned by the market.
assumption: every position in _positions came from LBPStrategy. registerPosition checks only owner == market and pool id, and caps the list at MAX_POSITIONS = 4.
invariant: "the pot at openRedemption = treasury quote + quote of the market's pool positions" and "out excludes the shares in the market's pool positions".
violation_path: one attacker transaction after migrationBlock: migrate → 4 dust mints to the market (one-sided quote-only ranges need no shares) → 4 registerPosition calls. migrate is permissionless and the attacker calls it, so no honest bundle runs first.
proof:
  Fork-test numbers: SUPPLY 10_000e18, RESERVED_FOR_LP 2_000e18, raise ≈ 9_000e6 at ≈ 1.125 USDC/share, lpRateMps 50%. The LP position N holds ≈ 2_250e6 tUSDC + 2_000e18 shares; T gets ≈ 6_750e6.
  Honest state: navPerShare = (6_750e6 + 2_250e6)*1e18/8_000e18 ≈ 1.125e6.
  After the attack: _positions[share] = [N+1..N+4] (dust), positionsOf().length == 4, so registerPosition(share, N) -> InvalidPosition(N).
  navPerShare = (6_750e6 + dust)*1e18/(10_000e18 - dust) ≈ 0.675e6. With the test floor (0.97 × IPO NAV ≈ 1.09e6), any caller delists at once.
  openRedemption: _closePositions burns only the dust NFTs. pot ≈ 6_750e6. out = 10_000e18 - 0 = 10_000e18 (the 2_000e18 LP shares in PoolManager count). payoutPerShare ≈ 0.675e6. Holders of 8_000e18 get ≈ 5_400e6 instead of ≈ 9_000e6. The 2_250e6 in NFT N is stuck (no market function burns an unregistered id) and the ≈ 1_350e6 pot slice for the 2_000e18 LP shares stays in the market.
description: An attacker registers four dust positions in the share pool first, so the market can never register or close the LBPStrategy position.
fix: Let registerPosition replace the registered position with the least liquidity when the list is full and the new position holds more liquidity.

---

FINDING | contract: VouchMarket | function: delist | bug_class: pre-migration-delisting | group_key: VouchMarket | delist | pre-migration-delisting
title: Anyone delists an agent during its IPO and zeroes the payout
severity: High
path: outsider → delist(share) while the auction runs → openRedemption(share) fixes payoutPerShare = 0 → migrate fails and its catch path pays the whole raise into the halted treasury → openRedemption can never run again.
input: none beyond timing; the treasury adopted its charter before migration (natural, so bidders see the charter during the auction).
assumption: delist and openRedemption assume the IPO is complete, so the raise is in the treasury and the share supply is with holders. Neither function checks that LBPStrategy migrated the listing.
seam: three-way (execution × periphery × first-principles)
trace: delist reads navOf(T) while the raise is in the CCA / LBPStrategy (periphery), counts all CCA-held shares as outstanding, passes the floor check, and halts the pool; LBPStrategy.migrate then reverts inside tryMigrate on DelistingHook.beforeAddLiquidity and its catch sends currency and reserves to the recipient T; openRedemption is one-shot (`if (l.redemptionOpen) revert AlreadySet()`), and sweepToRedemption is reachable only from openRedemption.
violated_principle: holders redeem at NAV after a delisting.
proof:
  Fork-test listing, charter adopted right after list() with navFloor 0.5e6. T holds 0 tUSDC.
  Block start+1: outsider calls delist(share): out = 10_000e18 - 0 - 0 = 1e22; navPerShare = 0*1e18/1e22 = 0 < 500_000 -> delisted. Then openRedemption(share): no charter asset balance, pot = 0 (sweep of 0), out = 1e22, payoutPerShare = 0, redemptionOpen = true.
  Bids of 4_000e6 + 3_000e6 + 2_000e6 are already locked in the CCA. At end+1 migrate: initialize passes (authorized), MINT hits PoolIsHalted, catch: sweepCurrency and transfer ≈ 9_000e6 tUSDC and 2_000e18 shares to T.
  Bidders claim 8_000e18 shares and redeem: payout = amount*0/1e18 = 0. T holds ≈ 9_000e6, is halted forever, and the market has no second sweep path. The raise stays under the treasury's own governance, so a malicious agent keeps it.
description: Before migration the raise is outside the treasury, so any caller delists the agent and fixes a zero payout for the holders.
fix: Make delist and openRedemption revert while LBPStrategy.registeredPoolIds still returns the listing's auction for its pool id.

---

FINDING | contract: VouchMarket | function: outstandingShares | bug_class: unsold-supply-counted | group_key: VouchMarket | outstandingShares | unsold-supply-counted
title: Unsold auction shares count as outstanding and dilute the redemption
severity: High
path: undersubscribed auction graduates → unsold shares stay in the CCA (sweepUnsoldTokens is callable only by TOKENS_RECIPIENT = the treasury) → outstandingShares and openRedemption's out include them → navPerShare is understated, any caller delists, and payoutPerShare is diluted.
input: timing only — act after endBlock and before the treasury calls sweepUnsoldTokens.
invariant: "out = shares owned by holders who can redeem". Unsold shares can only ever go to the treasury, which redeem() refuses (TreasuryCannotRedeem).
violation_path: migrate → delist(share) → openRedemption(share), all in one transaction after migrationBlock, before the treasury's sweep.
proof:
  Fork-test parameters with demand of 4_000e6 at the $1 floor: 4_000e18 sold, 4_000e18 unsold in the CCA (graduates, requiredCurrencyRaised = 0). migrate: LP ≈ 2_000e6 + 2_000e18 shares, T ≈ 2_000e6.
  navPerShare = (2_000e6 + 2_000e6)*1e18/(10_000e18 - 0 - 2_000e18) = 0.5e6; true NAV of holder shares = 4_000e6/4_000e18 = 1e6. Any floor in (0.5e6, 1e6], for example 0.6e6, lets any caller delist at once.
  openRedemption: close LP (2_000e6 in, 2_000e18 shares burned), sweep 2_000e6 -> pot 4_000e6; out = 8_000e18 - 0 = 8_000e18 (4_000e18 holders + 4_000e18 still in the CCA); payoutPerShare = 0.5e6. Holders get 2_000e6 instead of 4_000e6; the other 2_000e6 stays in VouchMarket forever, because the unsold shares can only reach T.
  The fork test never calls sweepUnsoldTokens, so in the intended flow the unsold shares stay in the CCA for good.
description: outstandingShares counts unsold shares that stay in the auction until the treasury sweeps them, so any caller delists early and holders get a smaller payout.
fix: Make openRedemption and the NAV-floor path of delist revert while the auction's sweepUnsoldTokensBlock is zero.

---

FINDING | contract: VouchMarket | function: openRedemption | bug_class: dust-donation-dos | group_key: VouchMarket | openRedemption | dust-donation-dos
title: A dust donation of a charter asset blocks openRedemption forever
severity: Medium
path: any holder of a charter asset (demo bidders and the keeper get tNVDA from the issuer; any LP gets it from a one-sided range in a stock pool, since StockPoolHook does not gate liquidity) → IERC20(asset).transfer(T, 1) → openRedemption reverts NotLiquidated → CharterSettlement.liquidate(T, asset, 0) reverts → no other path removes the dust.
input: 1 wei of a charter asset, sent to the delisted treasury.
assumption: liquidate can always bring every charter asset balance to exactly 0. openRedemption checks `IERC20(assets[i]).balanceOf(l.treasury) != 0`.
seam: execution × periphery
trace: liquidate swaps the whole balance in the StockPoolHook pool; for dust the v4 swap returns 0 out, or an out that rounds far outside the band, and _swap / _checkExecution revert.
violated_principle: holders can always redeem after liquidation.
proof:
  tNVDA ref 150e6, bandBpsClosed 300, fee 500.
  amountIn = 1: computeSwapStep takes the 1 wei as fee, amountOut = 0 -> `if (amountOut == 0 || amountOut < minAmountOut) revert InsufficientOutput(0, 0)`.
  amountIn = 1e10: ideal out 1.5 units, actual 1 -> execPrice = 1*1e18/1e10 = 1e8 < 150e6*(10_000-300)/10_000 = 145.5e6 -> PriceOutOfBand.
  Any balance below about 2e11 wei fails the band, so the guardian cannot clear it. The attacker sends again after each manual cleanup by the treasury and front-runs openRedemption. The quote in T stays there; holders get nothing until the treasury's own governance moves the dust out.
description: Any holder of a charter asset sends one wei to the delisted treasury, and liquidate cannot sell it, so openRedemption reverts for every caller.
fix: In openRedemption, revert only when the asset balance at the feed price is worth more than a small fixed dust limit.

---

LEAD | contract: VouchMarket | function: openRedemption | bug_class: unregistered-position-redemption | group_key: VouchMarket | openRedemption | unregistered-position-redemption
code_smells: registerPosition is a separate permissionless call after LBPStrategy.migrate; delist, navPerShare and openRedemption read only registered positions; openRedemption is one-shot and later registrations are never closed. An attacker who calls migrate, delist and openRedemption in one transaction (before any registration) gets navPerShare ≈ 0.675e6 instead of ≈ 1.125e6 with the fork-test numbers, and strands the LP NFT the same way as the MAX_POSITIONS finding.
description: A caller who runs migrate, delist and openRedemption in one transaction leaves the LP position unregistered for good. The delist step needs a charter floor above the understated NAV, which we did not prove for the deployed configuration.

LEAD | contract: CharterSettlement | function: navOf | bug_class: stale-price-delist | group_key: CharterSettlement | navOf | stale-price-delist
code_smells: navOf uses feed.priceOf(a).price with no check of the stale flag, of maxPriceAge, or of price == 0; VouchMarket.delist uses that NAV to let any caller delist, while _price refuses the same price for trades.
description: Any caller delists on a price that the reporter marked stale or that is days old. We did not build a case where the reporter's last good price is low enough to cross a real floor.

LEAD | contract: VouchMarket | function: redeem | bug_class: treasury-share-exclusion-bypass | group_key: VouchMarket | redeem | treasury-share-exclusion-bypass
code_smells: openRedemption sets out = totalSupply - balanceOf(treasury), and redeem blocks only msg.sender == treasury. If the treasury account transfers its shares (unsold or reserve leftovers) to another address after redemption opens, that address redeems shares that out excluded, and the last holders find the pot empty.
description: The treasury moves its excluded shares to another address, which redeems them and takes payout that belongs to other holders. Whether the governed treasury account can call transfer on the share token is not proven.

LEAD | contract: VouchMarket | function: list | bug_class: unverified-node | group_key: VouchMarket | list | unverified-node
code_smells: list accepts any p.node and p.ensName with no ENS ownership check; shareOfNode is first come, first served.
description: Any caller front-runs a sponsor's list call with the same node, so the real listing reverts with NodeTaken. The caller can also list a share under another agent's ENS name.

LEAD | contract: VouchMarket | function: delist | bug_class: charterless-listing | group_key: VouchMarket | delist | charterless-listing
code_smells: list does not require charterHash(treasury) != 0; delist reads guardian = 0 and navFloorPerShare = 0 for a treasury with no charter, so both branches fail.
description: A treasury that never adopts a charter keeps the raise, and nobody can delist it, so holders never reach redemption. The impact depends on what the governed treasury account lets its agent do.

LEAD | contract: CharterSettlement | function: liquidate | bug_class: whole-balance-liquidation | group_key: CharterSettlement | liquidate | whole-balance-liquidation
code_smells: liquidate sells balanceOf(treasury) in one swap with the band check; agents build positions in many in-band trades. With the DeployMarket seed (5_000 tNVDA full range at 150e6), a 1_000 tNVDA sale averages 150*5000/6000 = 125e6, which is 16.7% below the reference and fails any band below 1_700 bps.
description: The guardian cannot liquidate a holding larger than the pool depth inside the band, so openRedemption stays blocked. The keeper can move the pool price up first, so the block is not proven permanent.

LEAD | contract: VouchMarket | function: poolPositionAmounts | bug_class: spot-price-nav | group_key: VouchMarket | poolPositionAmounts | spot-price-nav
code_smells: poolPositionAmounts values the market's position at slot0 sqrtPrice; any trader moves slot0 in the share pool before delist. A buy below NAV lowers navPerShare until the pool price reaches NAV (fork numbers: a 100-share buy moves 1.125 to 1.1237).
description: A trader moves the share pool price in the same transaction as delist and lowers navPerShare. We found only a small change, not a case that crosses a realistic floor.

LEAD | contract: StockPoolHook | function: _beforeSwap | bug_class: band-leak-to-lp | group_key: StockPoolHook | _beforeSwap | band-leak-to-lp
code_smells: StockPoolHook gates swaps but not liquidity; a malicious agent trades at the edge of its band and pushes price through an accomplice's concentrated range just past the keeper's price.
description: A malicious agent sends up to the band on each trade to an accomplice LP, inside its daily limit. This loss is inside the charter rules, so it is a design limit, not a proven bug.
