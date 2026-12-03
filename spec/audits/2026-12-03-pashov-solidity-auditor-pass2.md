# 🔐 Security Review — agentic-markets

---

## Scope

|  |  |
| --- | --- |
| **Mode** | default |
| **Files reviewed** | `./contracts/src/AddrTimelockGuard.sol` · `./contracts/src/libraries/PayeeRulesLib.sol` · `./contracts/src/libraries/ENSv2ReaderLib.sol`<br>`./contracts/src/libraries/ENSIP31ParserLib.sol` · `./contracts/src/VouchHook.sol` · `./contracts/src/VouchSettlement.sol`<br>`./contracts/script/DeployVouch.s.sol` |
| **Confidence threshold (1-100)** | 75 |

---

## Findings

[95] **1. Anyone can remove the canonical pool's seed liquidity through the shared test router**

`DeployVouch._seed` · Confidence: 95

**Description**
The deploy script seeds the pool through PoolModifyLiquidityTest, which owns the position, so any caller removes it and then prices the pool against payers.

**Fix**

```diff
-        LIQUIDITY_ROUTER.modifyLiquidity(key, params, "");
+        VouchPoolSeeder seeder = new VouchPoolSeeder(POOL_MANAGER, cfg.deployer);
+        seeder.modifyLiquidity(key, params); // owner-only
```

---

[95] **2. An account operator signs its own unlimited mandate and spends the account's tokens**

`VouchSettlement.payByNameFromCallerUnderMandate` · Confidence: 95

**Description**
Nothing binds the mandate's principal to the paying account, so the operator signs a mandate with any key and the account pays any seller without limit.

**Fix**

```diff
+        address registered = accountPrincipal[msg.sender];
+        if (registered == address(0) || registered != m.principal) revert PrincipalNotRegistered(msg.sender, m.principal);
```

---

[90] **3. A change that can no longer execute stays pending and blocks every payment to the name**

`AddrTimelockGuard.executeAddressChange` · Confidence: 90

**Description**
After one change executes, the other pending change reverts for good but still counts as pending, so the settlement refuses the name until someone cancels it.

**Fix**

```diff
-        if (c.epoch != executedChanges[c.node]) revert StaleChange(changeId);
+        if (c.epoch != executedChanges[c.node]) return _drop(changeId, c, DropReason.Stale);
+        if (pendingChanges[p.node] != 0) revert ChangeAlreadyPending(p.node); // for everyone
```

---

[90] **4. A mandate meant for the account's own tokens also pulls the principal's tokens**

`VouchSettlement.payByNameUnderMandate` · Confidence: 90

**Description**
The signed mandate does not name who pays, so an agent uses an account-funded mandate to pull the principal's tokens through the other entry point.

**Fix**

```diff
+        address payer;   // in Mandate and MANDATE_TYPEHASH
+        if (m.payer != m.principal) revert MandatePayerMismatch(m.payer, m.principal);
```

---

[85] **5. The org key opens a change for any name and blocks its payments**

`AddrTimelockGuard.requestAddressChange` · Confidence: 85

**Description**
The org can request a change for a name the guard does not control, so the settlement refuses that name and the change never clears itself.

**Fix**

```diff
+    function enroll(bytes calldata dnsName) external returns (bytes32 node); // by the name's own address
+        if (!enrolled[p.node]) revert NotEnrolled(p.node);
```

---

[80] **6. Names outside the guard still skip the cooldown by flipping back to a seen address**

`VouchSettlement._screen` · Confidence: 80

**Description**
The guard-time check covers only names the guard controls, so a thief with a setter key outside it gets paid at once at an address seen earlier.

**Fix**

```diff
+            if (!addrGuard.enrolled(p.node)) revert PayeeNotEnrolled(p.node);
```

---

Findings List

| # | Confidence | Title |
|---|---|---|
| 1 | [95] | Anyone can remove the canonical pool's seed liquidity through the shared test router |
| 2 | [95] | An account operator signs its own unlimited mandate and spends the account's tokens |
| 3 | [90] | A change that can no longer execute stays pending and blocks every payment to the name |
| 4 | [90] | A mandate meant for the account's own tokens also pulls the principal's tokens |
| 5 | [85] | The org key opens a change for any name and blocks its payments |
| 6 | [80] | Names outside the guard still skip the cooldown by flipping back to a seen address |

---

## Leads

_Vulnerability trails with concrete code smells where the full exploit path could not be completed in one analysis pass. These are not false positives — they are high-signal leads for manual review. Not scored._

- **The guard writes to whatever resolver the name has at execution** — `AddrTimelockGuard.executeAddressChange` — The node check cannot fail, so a swapped resolver makes the guard record a change it never wrote.
- **Linked records, the default record and the default coin type escape the guard** — `AddrTimelockGuard.executeAddressChange` — PermissionedResolver stores addresses per record and falls back to the default coin type, and holders of ROLE_LINK or the default-coin setter change the payee with no delay.
- **The deploy script sets a 60-second guard delay** — `DeployVouch.run` — The sentinel has one minute to veto a change from a stolen key.
- **A resolver with no code or bad ABI output makes readPayee revert** — `ENSv2ReaderLib.readPayee` — try/catch does not catch a failure to decode the return data.
- **The ERC-165 probe in front of the URC-5 check still fails open** — `VouchSettlement._enforceVenue` — A token whose supportsInterface reverts or runs out of gas loses venue enforcement.
- **Two spellings of one name may give two replay keys** — `VouchSettlement._prepare` — The replay key hashed the name string, not the resolved node.
- **A new owner of an expired seller name is paid after the cooldown** — `VouchSettlement._screen` — Payments bind to a name string, not to a registration.
- **A mandate agent adds liquidity outside the funded band and pays into it** — `VouchSettlement.payByNameUnderMandate` — The mandate bounds spend in tokenIn but not price.
- **amountOut is cast to int256 without a check** — `VouchSettlement.unlockCallback` — Only the hook's exact-output check stops a wrapped negative value.

---

> ⚠️ This review was performed by an AI assistant. AI analysis can never verify the complete absence of vulnerabilities and no guarantee of security is given. Team security reviews, bug bounty programs, and on-chain monitoring are strongly recommended. For a consultation regarding your projects' security, visit [https://www.pashov.com](https://www.pashov.com)
