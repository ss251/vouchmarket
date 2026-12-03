# Audit pass 1: what we changed

The report `2026-12-03-pashov-solidity-auditor-pass1.md` is the Pashov Audit Group solidity-auditor skill (v4.1), run once with 12 agents on Opus over commit `a3d94e9` (Thu 3 Dec, about 23:08 IST). This file records what each finding and lead led to. Re-run the auditor before the Sepolia deploy.

## Findings

| # | Finding | Status | Change |
|---|---|---|---|
| 1 | A mandate agent routes the principal's payment through its own high-fee VouchHook pool | Fixed | VouchHook now uses `beforeInitialize`: only `poolCreator` (the deployer) can create VouchHook pools, and the LP fee is capped at 1% (`MAX_POOL_FEE`). Tests: `test_onlyPoolCreatorInitializes`, `test_poolFeeCapped`. |
| 2 | The settled-invoice key has no seller, so one seller's id blocks another seller's invoice | Fixed | Replay key is now `(payer, keccak256(seller), invoiceId)`; `settledInvoices(payer, seller, invoiceId)` reads it. Test: `test_sameInvoiceIdFromTwoSellers`. |
| 3 | An old pending address change executes after a newer rotation | Fixed | AddrTimelockGuard stores an execution epoch per name and refuses a change requested before the latest execution (`StaleChange`), and refuses a change whose requester no longer holds the name (`RequesterLostAuthority`). Tests: `test_staleChangeFromRotatedKeyCannotExecute`, `test_requesterMustStillHoldTheName`. |
| 4 | The cooldown counts from the first sighting, so a return to an old address is paid at once | Fixed for guarded names | The settlement reads AddrTimelockGuard: it refuses a name with a pending change (`AddressChangePending`) and a name whose address the guard changed less than `payeeCooldown` ago. Test: `test_flipBackThroughGuardWaitsCooldown`. Names whose address can change outside the guard keep the first-sighting rule; that limit goes in the README. |

## Leads

| Lead | Status |
|---|---|
| Seller names its own high-fee pool in an invoice | Closed by fix 1. |
| Mandate agent moves the canonical pool price around its own mandate payment | Open. Only settlement swaps reach the pool, so an agent can move the price by paying its own name. A mandate price bound (maximum input per unit of output) is the follow-up. |
| Daily budget resets at UTC midnight | By design, documented in the interface spec. |
| A stolen name key opens many change requests | Fixed: a name's own key may hold one pending request at a time (`ChangeAlreadyPending`). |
| The guard accepts a zero delay | Fixed: `ZeroDelay`. |
| The guard re-resolves the resolver at execution | Reduced: execution now re-reads the name and requires the same node. |
| Any ENS name holder swaps through VouchHook pools by paying itself | Open, by design: pools only take name-bound payments; documented. |
| A URC-5 token whose `venueEnforcement` reverts counts as unenforced | Fixed: such a token is now treated as enforcing (fail closed). |
| A zero-amount invoice is accepted | Fixed: `ZeroAmount`. |
| One invoice can be paid once per funding path | Open, by design: each payer has its own replay space. |
| A submitter wraps a signed payByName between its own payments | Open; bounded by the buyer's signed permit amount. |
