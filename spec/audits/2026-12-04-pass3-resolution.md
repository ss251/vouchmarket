# Audit pass 3: what we changed

`2026-12-04-pashov-solidity-auditor-pass3.md` is the third run of the Pashov solidity-auditor skill,
four agents over the plan-v3 market contracts as bundled on Fri 4 Dec at 12:05 IST (main then
landed them, with `burnUnsold`, at `5aef3f6`). Every finding below was reported by two or
more agents; the numbers are theirs. Tests named below are in `contracts/test/`; the fork tests run on
a Sepolia fork against Uniswap's deployed Launchpad, PoolManager, PositionManager and Permit2.

## Findings

| # | Finding | Severity | Status | Change |
|---|---|---|---|---|
| 1 | `list` accepts any treasury, so anyone lists a second share against a live treasury, delists it and redeems the treasury's tUSDC through the second share | Critical / High (all four) | Fixed | The registrar approves each listing with `approveListing(node, treasury, sponsor)`; `list` takes only that sponsor for that node and treasury (`NotApproved`), and a treasury backs one listing (`TreasuryTaken`, `shareOfTreasury`). This also binds the ENS node to its approved treasury, which closes the node-squatting finding (Medium, agent 2). Test: `test_listingNeedsTheRegistrarsApproval`. |
| 2 | Anyone mints dust positions to the market and fills `MAX_POSITIONS` through `registerPosition`, so the real pool position is never counted or closed | High (all four) | Fixed | `registerPosition` is gone. The DelistingHook records a position only when the PositionManager mints it for LBPStrategy (`IMsgSender(positionManager).msgSender() == strategy`), and VouchMarket keeps it only if the market owns it in that agent's pool (`recordPosition`, hook-only, never reverts so it cannot fail a migration). Test: `test_ipoClearsThroughLaunchpadAndFundsTreasury` mints a foreign position to the market and checks it does not count. |
| 3 | Before migration the raise is outside the treasury, so anyone delists on NAV and opens redemption with a pot of 0 | High / Medium (all four) | Fixed | The NAV-floor branch of `delist` needs a recorded pool position (`NotMigrated`), `delist` needs the auction over (`burnUnsold`), and `openRedemption` needs `LBPStrategy.migrate` to have run (`registeredPoolIds` cleared). A guardian delisting before migration makes `migrate` fail safe into the treasury, and redemption pays that raise to the holders. Test: `test_guardianDelistingBeforeMigrationReturnsTheRaise`. |
| 4 | Unsold auction shares count as outstanding and dilute NAV and the payout | High (three) | Fixed before this pass landed | The auction's `tokensRecipient` is the market; `burnUnsold` sweeps and burns them, and `delist` calls it. Agent 2 checked the new code and found no way to make it revert. |
| 5 | One wei of a charter asset sent to a delisted treasury cannot be liquidated and blocks `openRedemption` forever | Medium (all four) | Fixed | `openRedemption` ignores a charter asset worth less than 1 tUSDC at the feed price (`REDEMPTION_DUST_QUOTE`). Test: `test_delistingHaltsPoolAndRedemptionPaysAtNav` donates 0.001 tNVDA after liquidation. |
| 6 | Any address adopts a charter and so trades in the stock pools, around agent trades inside their band | Medium (agent 2) | Fixed | `adoptCharter` needs `approvedTreasury` (`TreasuryNotApproved`), set by `approveListing` or by the registrar. Test: `test_onlyApprovedTreasuriesAdoptCharters`. |
| 7 | `payoutPerShare` keeps whole quote units only, and `redeem` pays from one balance shared by every listing | Low (agent 1) and leads (agents 1, 3, 4) | Fixed | `openRedemption` fixes the listing's `potLeft` and `sharesLeft`; `redeem` pays `amount * potLeft / sharesLeft` and never more shares than were counted (`ExceedsOutstanding`), so one listing cannot reach another's pot. |
| 8 | With no share outstanding, anyone delists and the treasury's tUSDC is locked in the market | Low (agent 1) | Fixed | The NAV branch of `delist` refuses when no share is outstanding, and `openRedemption` refuses (`NothingToRedeem`). |

## Leads

| Lead | Status |
|---|---|
| `navOf` uses the feed's last price even when it is stale, so a NAV-floor delisting can rest on an old price | Fixed: anyone's NAV-floor delisting needs every held charter asset (above 1 tUSDC of value) priced inside the charter's `maxPriceAge` and not marked stale (`PriceStale`); the guardian's delisting is unchanged. Test: `test_navDelistingNeedsFreshPrices`. |
| A late reporter transaction can replace a newer price with an older one | Fixed: `post` ignores a price observed before the stored one (`OlderPriceIgnored`), without reverting the reporter's batch. Test: `test_olderPriceIsIgnored`. |
| `liquidate` sells the whole balance in one swap; a holding large for the pool depth sells outside the band | Fixed: `liquidatePart(treasury, asset, amountIn, minAmountOut)` sells in pieces under the same guardian, delisting, band and price rules. Test: `test_guardianLiquidatesInParts`. |
| The keeper's `keeperSwap` has no limit and could move a pool before a liquidation | By design: the keeper is a trusted role (it fixes the stock pools to the reporter's price). |
| The sponsor (account owner) may revoke the treasury's tUSDC allowance and so block `sweepToRedemption` | Handed to the agents lane: the governed account's policy must not let the owner change the CharterSettlement allowance. |
| A share-pool trade in the same transaction as `delist` moves `poolPositionAmounts` | Open, bounded: the move stops where the pool price equals NAV (agent 3's formula). |
| The daily limit resets at 00:00 UTC, so an agent can spend two limits in two seconds | By design. |
| The treasury could transfer shares that `out` excluded and redeem them | Bounded by fix 7: redemption never pays past the listing's pot or its counted shares, but such shares would take payout meant for the last holders. The governed account grants no share transfer. |

The three lead fixes above landed after the Sepolia deploy at `14ccee1`, so the deployed contracts do not have them yet; a redeploy brings them.
