# 🔐 Security Review — agentic-markets

---

## Scope

|  |  |
| --- | --- |
| **Mode** | default |
| **Files reviewed** | `./contracts/src/AddrTimelockGuard.sol` · `./contracts/src/libraries/PayeeRulesLib.sol` · `./contracts/src/libraries/ENSv2ReaderLib.sol`<br>`./contracts/src/libraries/ENSIP31ParserLib.sol` · `./contracts/src/VouchHook.sol` · `./contracts/src/VouchSettlement.sol` |
| **Confidence threshold (1-100)** | 75 |

---

## Findings

[100] **1. Mandate agent routes the principal's payment through its own high-fee VouchHook pool**

`VouchSettlement.payByNameUnderMandate` · Confidence: 100

**Description**
Any address can create a VouchHook pool with a 99% fee, so a mandate agent pays an allowed seller dust and keeps most of the principal's tokens as LP fees.

**Fix**

```diff
-            beforeInitialize: false,
+            beforeInitialize: true,
+    function _beforeInitialize(address sender, PoolKey calldata key, uint160) internal view override returns (bytes4) {
+        if (sender != poolCreator) revert UnauthorizedPoolCreator(sender);
+        if (key.fee > MAX_POOL_FEE) revert PoolFeeTooHigh(key.fee);
+        return BaseHook.beforeInitialize.selector;
+    }
```

---

[95] **2. Settled-invoice key has no seller, so one seller's id blocks another seller's invoice**

`VouchSettlement._prepare` · Confidence: 95

**Description**
The contract keys a settled invoice by payer and invoiceId only, so a payment to one seller blocks the same id for a second seller.

**Fix**

```diff
-        if (settledInvoices[payer][inv.invoiceId]) revert InvoiceAlreadySettled(inv.invoiceId);
-        settledInvoices[payer][inv.invoiceId] = true;
+        bytes32 key_ = invoiceKey(inv.seller, inv.invoiceId);
+        if (_settled[payer][key_]) revert InvoiceAlreadySettled(inv.invoiceId);
+        _settled[payer][key_] = true;
```

---

[85] **3. An old pending address change executes after a newer rotation**

`AddrTimelockGuard.executeAddressChange` · Confidence: 85

**Description**
Any caller can execute a change that a former name key queued, after the org rotated the name, so the old key gets payments again.

**Fix**

```diff
+        if (c.epoch != executedChanges[c.node]) revert StaleChange(changeId);
+        if (c.requester != org && c.requester != p.addr) revert RequesterLostAuthority(c.requester, p.addr);
```

---

[80] **4. The cooldown counts from the first sighting, so a return to an old address is paid at once**

`VouchSettlement._screen` · Confidence: 80

**Description**
An attacker who sets the name back to an address the settlement saw earlier gets paid at once, because the clock keeps the first sighting.

**Fix**

```diff
+        if (address(addrGuard) != address(0)) {
+            if (addrGuard.hasPendingChange(p.node)) revert AddressChangePending(p.node);
+            uint64 changedAt = addrGuard.lastExecutedAt(p.node);
+            if (changedAt != 0 && block.timestamp < uint256(changedAt) + payeeCooldown) {
+                revert AddressChangedRecently(p.node, p.addr, changedAt);
+            }
+        }
```

---

Findings List

| # | Confidence | Title |
|---|---|---|
| 1 | [100] | Mandate agent routes the principal's payment through its own high-fee VouchHook pool |
| 2 | [95] | Settled-invoice key has no seller, so one seller's id blocks another seller's invoice |
| 3 | [85] | An old pending address change executes after a newer rotation |
| 4 | [80] | The cooldown counts from the first sighting, so a return to an old address is paid at once |

---

## Leads

_Vulnerability trails with concrete code smells where the full exploit path could not be completed in one analysis pass. These are not false positives — they are high-signal leads for manual review. Not scored._

- **The guard accepts a zero delay** — `AddrTimelockGuard.constructor` — With delay 0 the org requests and executes in one transaction and the sentinel cannot veto.
- **The guard re-resolves the resolver at execution** — `AddrTimelockGuard.executeAddressChange` — A name moved to another resolver between request and execution makes the guard write to that resolver. No write to a victim name is shown.
- **A stolen name key opens many change requests** — `AddrTimelockGuard.requestAddressChange` — The sentinel must veto each request in time, and one missed veto sets the address.
- **Any ENS name holder swaps through VouchHook pools by paying itself** — `VouchHook._beforeSwap` — Pools take only settlement swaps, so prices drift from the market and a name holder can sandwich a payment. No LP loss is shown.
- **A URC-5 token whose venueEnforcement call reverts is treated as unenforced** — `VouchSettlement._enforceVenue` — The settlement then accepts any VouchHook pool for that token.
- **A zero-amount invoice is accepted and emits PaidByName** — `VouchSettlement._execute` — Any buyer emits a payment event for a seller's real invoice id with zero amount, and a mandate agent can use up invoice ids at no cost.
- **One invoice can be paid once per funding path** — `VouchSettlement._prepare` — The replay key uses the funding address, so an agent pays the same invoice by payByName and again under a mandate.
- **Any submitter wraps a signed payByName between two of its own payments** — `VouchSettlement.payByName` — The submitter moves the price and the buyer pays up to the permit amount. Profit after fees is not measured.
- **A seller names its own high-fee VouchHook pool in an invoice** — `VouchSettlement.payByName` — The invoice poolId comes from the seller and any VouchHook pool passed the route check. Same root as finding 1; the buyer's permit amount is the only limit.
- **The daily budget resets at UTC midnight** — `VouchSettlement.payByNameUnderMandate` — An agent spends two daily budgets across midnight. This matches the documented per-UTC-day rule.
- **A mandate agent moves the canonical pool price around its own mandate payment** — `VouchSettlement.payByNameUnderMandate` — The mandate has no price bound, and the agent can swap through the pool by paying its own name. Profit after fees is not measured.

---

> ⚠️ This review was performed by an AI assistant. AI analysis can never verify the complete absence of vulnerabilities and no guarantee of security is given. Team security reviews, bug bounty programs, and on-chain monitoring are strongly recommended. For a consultation regarding your projects' security, visit [https://www.pashov.com](https://www.pashov.com)
