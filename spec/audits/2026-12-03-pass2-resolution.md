# Audit pass 2: what we changed

`2026-12-03-pashov-solidity-auditor-pass2.md` is the second run of the Pashov Audit Group solidity-auditor skill (v4.1, 12 agents on Opus) over commit `9a2b8fb` (Thu 3 Dec, 23:25 IST), with the pass-1 findings given to the agents as known ground. The deploy script was in scope this time. Tests named below are in `contracts/test/`.

## Findings

| # | Finding | Status | Change |
|---|---|---|---|
| 1 | Anyone can remove the canonical pool's seed liquidity through the shared test router, then price the pool against payers | Fixed | New `VouchPoolSeeder`: the position belongs to a contract only the deployer can call. `DeployVouch` seeds through it. Tests: `VouchPoolSeeder.t.sol`. |
| 2 | An account operator signs its own unlimited mandate for `payByNameFromCallerUnderMandate` | Fixed | The account registers its principal with `setAccountPrincipal` (under its owner's authority); the account path requires `m.principal` to be that principal (`PrincipalNotRegistered`). Test: `test_accountMandateNeedsRegisteredPrincipal`. |
| 3 | A mandate meant for the account's own tokens also pulls the principal's tokens | Fixed | `Mandate` signs `payer` again: `payer == principal` for `payByNameUnderMandate`, `payer == msg.sender` for the account path (`MandatePayerMismatch`). Test: `test_mandatePayerIsBinding`. |
| 4 | A change that can no longer execute stays pending and blocks payments to the name | Fixed | One pending change per name for everyone (org included); a stale change, one whose requester lost the name, or one for a resolver the name no longer uses is dropped by `executeAddressChange` instead of reverting. Tests: `test_onePendingChangePerNameForEveryone`, `test_requesterMustStillHoldTheName`, `test_changeDroppedWhenResolverChanges`. |
| 5 | The org key opens a change for any name and blocks its payments | Fixed | Names enrol themselves with `enroll` (only the name's current address can); requests are accepted only for enrolled names (`NotEnrolled`). Test: `test_onlyEnrolledNamesTakeRequests`. |
| 6 | Names outside the guard can still skip the cooldown by flipping back to a seen address | Fixed | With a guard configured, the settlement pays only enrolled names (`PayeeNotEnrolled`), so every address change it accepts has a guard timestamp. Test: `test_unenrolledNameRefused`. |

## Leads

| Lead | Status |
|---|---|
| A resolver with no code or bad output makes `readPayee` revert | Fixed: low-level call, refusal `ResolverReadFailed`. Test: `test_codelessResolverRefusedCleanly`. |
| `amountOut` cast to `int256` without a check | Fixed: `AmountTooLarge` above `int128` max. |
| Two spellings of one name may give two replay keys | Fixed: replay is keyed by the resolved node; `settledInvoices(payer, node, invoiceId)`. |
| The guard writes to whatever resolver the name has at execution | Fixed: the change records its resolver and is dropped if the name moved. |
| Linked records, the default record and the default coin type escape the guard | Configuration, handed to the ENS lane: on each seller resolver nobody may hold `ROLE_LINK`, root `ROLE_SET_ADDRESS`, a setter for the default coin type, or `ROLE_UPGRADE`; coin type 60 must be set. Listed in the interface spec. |
| A mandate agent adds liquidity outside the funded band and pays into it | Open. The per-invoice cap bounds the loss; a mandate price bound is the follow-up. |
| The ERC-165 probe in front of the URC-5 check fails open | Open; only the pool creator makes pools, and no URC-5 token is in the demo. |
| A new owner of an expired seller name is paid after the cooldown | Open; a re-registered name must also re-enrol in the guard, which only its new address can do. Documented. |
| 60-second guard delay in the deploy script | By design for the Sepolia demo; production delay is a deploy parameter (`GUARD_DELAY`). |
