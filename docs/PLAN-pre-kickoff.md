> Pre-kickoff planning document, written on 2026-12-03 (IST) before the event started at 22:30 IST. It contains no code. It is committed at kickoff as written, with internal file references removed. The build that follows may diverge from it; spec/ records the decisions made during the event.

# VouchHook.eth — Pre-Kickoff Build Kit (ETHGlobal Agentic Markets)

**Date:** `2026-12-03` (IST) · **Kickoff:** Thu `2026-12-03 22:30 IST` · **Submission Hard-Stop:** Sun `2026-12-06 22:30 IST` (72h Classic "From Scratch")  
**Compliance:** **Planning documents ONLY** — zero project code, repositories, wallets, designs, assets, or transactions created before Thu `22:30 IST` ([ETHGlobal Classic Rules](https://ethglobal.com/events/agenticmarkets/info/details)). Public-safe (local paths scrubbed so this spec can be committed directly at kickoff as `docs/PLAN-pre-kickoff.md`).  
**Owner Mandate:** Competing with staked ETH — a valid, live, on-time submission by **Sun `20:30 IST`** (video recorded by **Sun `18:00 IST`**) is mandatory.  
**Model Split:** **Claude Opus 5.5** across all 72 hours (contracts, ENSv2 wiring, Foundry unit/fuzz/invariant/fork tests, Permit2/relayer/MCP/sentinel backend, generic `Uniswap/uniswap-ai` PR, forensic `FEEDBACK.md`) + **Gemini Hydrogen** on frontend UI, visual QA, and demo polish.

## Kit Index & Critic Fixes Summary
- **Part 1 — Build Spec:** Architecture with Round-1 & Build-Kit critic fixes (`VouchSettlement.payByName` runs URC-5 first via `ERC165Checker`; `VouchHook.beforeSwap` resolves ENSv2 `addr` + `ENSIP-31` + `vouch-status` live on L1 and attests recipient via `tstore` for `VouchSettlement` to enforce; `AddrTimelockGuard` + autonomous `sentinel` watcher), exact contract interfaces, 3-name ENSv2 fleet + `grantSetterRoles` EAC + bidirectional `ENSIP-25` + live `ENSIP-26` MCP + client-verified `ENSIP-28` + on-chain `ENSIP-31`, 4 demo beats (`2:40`), judge-first `README.md` outline, and line-by-line mapping to ENS (`$5k`) & Uniswap Classic (`$3k`) briefs.
- **Part 2 — Verified Sepolia Reference Pack:** Every ENSv2 & Uniswap v4 Sepolia address verified live via `eth_getCode` at block `12,262,493` (`2026-12-03`) + pinned `ensdomains/contracts-v2@07e55a05...` ABI JSON URLs, `@openzeppelin/uniswap-hooks` `BaseHook` (replacing removed `v4-periphery` `BaseHook`), URC-5 `IVenuePolicy` & `VenueGatedToken` trap, and exact Sepolia ERC-7930 test vectors.
- **Part 3 — 72-Hour Hour-by-Hour Plan:** Full-72h Claude Opus 5.5 + Gemini Hydrogen lanes, self-contained Night-1 fork tests (`G0`–`G10`), ordered stake-safe cut list, video by `Sun 18:00 IST`, submission by `Sun 20:30 IST`.
- **Part 4 — Risk Register:** Post-cutoff ABIs, zero-mainnet-ETH free faucet fan-out, 3-RPC fallback, Vercel 10s async polling & per-action keys, demo state auto-protection, and Classic-rule compliance.
- **Part 5 — Fresh Claude Opus 5.5 Critic Review:** Full 19-point first-12-hour bug audit + 13-point judge-gap audit — **every finding folded into Parts 1–4 above** (including: `auto_detect_solc = true` for `v4-core` `0.8.26`, `vm.computeCreateAddress` breaking circular constructor, `_enforceUrc5` before `poolKey.hooks`, `ERC165Checker`, `sync`→`transfer`→`settle`→`take(actualOut)` + CEI, `tokenOut`/`poolId` in Permit2 witness, `V4Quoter` allowlist, real LLM/MCP buyer loop + autonomous sentinel watcher, explicit `universalResolverAddress: 0xeEeE...EeEe` in `viem`, `gas: 500_000n` for mined reverts, arbitrary ENS lookup input, and pre-executed fallback TxID panel).

---


---

<!-- BEGIN 01-build-spec.md -->

# VouchHook.eth — Build Specification (v2, Opus Critic Fixes Folded In)

**Date:** `2026-12-03` (IST) · **Compliance:** Planning document ONLY — zero project code, repositories, wallets, designs, assets, or transactions created before Thu `2026-12-03 22:30 IST` ([ETHGlobal Classic Rules](https://ethglobal.com/events/agenticmarkets/info/details)). *(Reminder: before committing this spec to the public hackathon repo as `docs/PLAN-pre-kickoff.md`, scrub any local filesystem paths or internal notes.)*  
**Target Network:** Ethereum Sepolia (`chainId = 11155111`, `$0` spending, `$0` mainnet funds).  
**Target Prizes:** ENS `"Best Integration of AI Agents with ENSv2"` (`$5,000`: `$2k / $1.5k / $1k / $500`) + Uniswap Foundation `"Build with Uniswap"` Classic (`$3,000`: `$1.5k / $1k / $500`).

---

## 1. Architecture With Round-1 & Build-Kit Critic Repairs

**One-Line Pitch:** An autonomous buyer agent resolves a seller's **ENSv2 name**, calls its **ENSIP-26** MCP endpoint for an invoice, and signs the seller's **ENS name** (never a raw `0x` address) inside a Permit2 witness; `VouchSettlement.payByName` enforces **URC-5** canonical venue checks *first*, while **`VouchHook.beforeSwap`** resolves the seller's live ENSv2 `addr` + **ENSIP-31** payment preference on L1 (~74.1k gas) and attests the payout recipient via EIP-1153 `tstore` for `VouchSettlement` to enforce—backed by a timelocked, autonomously sentinel-vetoed ENSv2 fleet.

### Key Architectural Repairs Folded In
1. **Hook vs. Settlement Boundary (Round-1 + Build-Kit Critics):**
   - **`VouchSettlement.payByName`** runs `_enforceUrc5(outputToken, poolKey)` **FIRST** (using `ERC165Checker.supportsInterface`, so plain tokens like `MockUSDC` never revert, and unauthorized pools revert `VenueNotAllowed` *before* checking `poolKey.hooks == vouchHook`).
   - **`VouchHook.beforeSwap`** guarantees LPs that every swap in a `VouchHook` pool is a verified, live-ENSv2-resolved name-bound payment: resolves `addr` + `payment-preference` (ENSIP-31) + `vouch-status` via `UniversalResolver.findResolver` → `IExtendedResolver.resolve(multicall)`, rejects mismatches or paused payees, and writes `(resolvedAddr, invoiceId)` to EIP-1153 `tstore`.
   - **Honest Enforcement Wording (Build-Kit Critic #10):** Because `PoolManager.take()` does not read hook transient storage directly, describe the recipient lock accurately as **"hook-attested, settlement-enforced"** (with `VouchSettlement` calling `vouchHook.consumeLockedPayee(invoiceId)` before `poolManager.take`). *(Optional stretch: move payout into `afterSwap` + `afterSwapReturnDelta`.)*
2. **Timelock + Autonomous Sentinel Veto & Trust Boundary Honesty (Critics #13 & #18):**
   - `AddrTimelockGuard` receives `ROLE_SET_ADDRESS` AND `ROLE_SET_ADDRESS_ADMIN` + `ROLE_UPGRADE` on `SellerResolver` (with direct owner bits revoked), while the README's `"Limits, Honestly"` section transparently documents any remaining `UserRegistry` root authority (`ROLE_SET_RESOLVER` — optionally also transferred to `AddrTimelockGuard` in the final Sepolia setup!).
   - An **autonomous `sentinel.<fleet>.eth` watcher** listens to `AddrRotationProposed` events and auto-vetoes rotations targeting any non-allowlisted address—both supplying a genuine autonomous agent loop AND preventing demo state corruption across judges!
3. **Real AI Agent Loop (Build-Kit Critic — ENS Judge Gap):**
   - The Buyer Agent is a real LLM/MCP client loop: resolves `seller.<fleet>.eth` via Sepolia `UniversalResolverProxy` (`0xeEeE...EeEe`) → fetches `agent-endpoint[mcp]` → calls `/api/mcp` to obtain an invoice (`invoiceId`, `exactAmountOut`, `tokenOut`, `poolId`) → verifies ENSIP-25 & ENSIP-28 → signs Permit2 witness → submits `payByName`.
4. **Scope Frozen for High-Craft 72h Execution:** 3 ENSv2 subnames (`seller`, `pricing`, `sentinel.<fleet>.eth`), 4 demo beats (`2:40`), 1 **generic** `Uniswap/uniswap-ai` PR (`pay-with-any-token` adding ENS resolution + URC-5 `venueAllowed` pre-check with zero coupling to `VouchHook`), zero Sepolia Trading API calls.

### End-to-End Settlement & Governance Flow

```mermaid
sequenceDiagram
    participant Buyer as Buyer Agent (LLM + MCP Client)
    participant MCP as Seller /api/mcp (ENSIP-26)
    participant Settle as VouchSettlement (payByName)
    participant Token as Output Token (VouchVenueToken / MockUSDC)
    participant P2 as Permit2 (0x0000...BA3)
    participant PM as Uniswap v4 PoolManager
    participant Hook as VouchHook (beforeSwap)
    participant ENS as ENSv2 Sepolia (URP -> SellerResolver)
    participant Guard as AddrTimelockGuard + Sentinel Watcher

    Buyer->>ENS: Resolve seller.<fleet>.eth (ENSIP-26 endpoint, ENSIP-25/28 verify)
    Buyer->>MCP: Request invoice (invoiceId, exactOut, tokenOut, poolId)
    Buyer->>Settle: Signed Permit2 Witness(dnsNameHash, invoiceId, tokenOut, exactOut, poolId, hook)
    Settle->>Settle: Check !settledInvoices[invoiceId] (mark true BEFORE unlock - CEI)
    Settle->>Token: ERC165Checker.supportsInterface(IVENUE_POLICY_ID) -> venueAllowed(PM, poolId, false)
    alt Unauthorized / Copycat Pool
        Token-->>Settle: false -> revert VenueNotAllowed
    end
    Settle->>Settle: Check poolKey.hooks == VouchHook
    Settle->>P2: permitWitnessTransferFrom(permit, witness, sig) -> pull maxAmountIn
    Settle->>PM: unlock(swap exactOut = +exactAmountOut, hookData = dnsName, invoiceId)
    PM->>Hook: beforeSwap(sender=Settle, key, params, hookData)
    Hook->>ENS: try findResolver(dnsName) -> resolver.resolve(multicall[addr, data("payment-preference"), data("vouch-status")])
    alt Unregistered / Revoked / ENSIP-31 Mismatch
        Hook-->>PM: revert (wrapped ERC-7751 0x90bfb865)
    end
    Hook->>Hook: tstore(LOCKED_PAYEE_SLOT, resolvedAddr) & emit NameBoundSwapAuthorized
    PM-->>Settle: BalanceDelta (verify actualOut == exactAmountOut)
    Settle->>Hook: consumeLockedPayee(invoiceId) -> resolvedAddr (tload + clear)
    Settle->>PM: sync(currencyIn) -> transfer(actualIn) -> settle() -> take(currencyOut, resolvedAddr, actualOut)
    Settle->>Buyer: Refund (maxAmountIn - actualIn)
    Note over Guard,ENS: Separate Path: owner proposes addr rotation -> Sentinel Watcher auto-vetoes unknown targets
```

---

## 2. Exact Contract Interfaces (Functions, Events, Custom Errors)

**Compiler Rule (Opus Critic #1):** Use `v4-template`'s exact `lib/` tree (`v4-core` + `@openzeppelin/uniswap-hooks`), set `auto_detect_solc = true`, `evm_version = "cancun"`, `optimizer = true`, `via_ir = true` in `foundry.toml` — **do NOT pin a single global `solc` version** (since `v4-core` `PoolManager.sol` uses `pragma 0.8.26`).  
**Deployment Order Rule (Opus Critic #2):** Pre-compute `VouchSettlement` address via `vm.computeCreateAddress(deployer, nonce + 1)` before running `HookMiner.find` for `VouchHook` (or provide a one-time deployer-only `initSettlement(address)` callable once right after deploy).

### 2.1 `VouchHook.sol` (~180 LOC)
Inherits `@openzeppelin/uniswap-hooks/src/base/BaseHook.sol`. Mined via deterministic CREATE2 deployer (`0x4e59b448...56C`) with **`BEFORE_SWAP_FLAG` (`1 << 7 = 0x0080`) ONLY** (`uint160(addr) & 0x3FFF == 0x0080`).

- **Constructor:** `constructor(IPoolManager _poolManager, IUniversalResolver _universalResolver, address _settlement, address _v4Quoter)`
- **Hook Permissions:** `beforeSwap = true`; all other 13 flags `false`.
- **Transient Storage Slots (EIP-1153):**
  - `LOCKED_PAYEE_SLOT = bytes32(uint256(keccak256("vouchhook.transient.lockedPayee")) - 1)`
  - `LOCKED_INVOICE_SLOT = bytes32(uint256(keccak256("vouchhook.transient.lockedInvoice")) - 1)`
- **External / Public Functions:**
  - `getHookPermissions() external pure returns (Hooks.Permissions memory)`
  - `_beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData) internal override returns (bytes4, BeforeSwapDelta, uint24)`:
    1. Allow `sender == settlement` OR `sender == v4Quoter` (so `V4Quoter` can quote exact-out `maxAmountIn` cleanly without reverting! Skip `tstore` when `sender == v4Quoter`). Otherwise revert `UnauthorizedSettlement(sender)`.
    2. Require `params.amountSpecified > 0` (exact-output required; else revert `ExactOutputRequired()`).
    3. Compute **`Currency outCurrency = params.zeroForOne ? key.currency1 : key.currency0;`** and `address outputToken = Currency.unwrap(outCurrency);` (Opus Critic #7).
    4. Decode `hookData` as `(bytes memory dnsName, bytes32 invoiceId)`.
    5. Resolve live ENSv2 state via `ENSv2ReaderLib.readPayee(universalResolver, dnsName)`:
       - Wraps `universalResolver.findResolver(dnsName)` in `try/catch` mapping any revert or `resolver == address(0)` to `NoEnsResolver(dnsName)` (Opus Critic #11).
       - Calls `IExtendedResolver(resolver).resolve(dnsName, multicall([addr(node), data(node, "payment-preference"), data(node, "vouch-status")]))`.
       - Handles empty `statusBytes` explicitly (empty or `uint8(1)` = active; `uint8(0)` = paused — never blind `abi.decode` on 0 bytes! Opus Critic #11).
    6. Validate: `payee != address(0)` (`EmptyPayeeAddress`), `active == true` (`PayeePausedOrRevoked`), and `ENSIP31ParserLib.acceptsTokenOnChain(prefBytes, block.chainid, outputToken)` (malformed bytes → `MalformedPaymentPreference`; non-empty valid preference excluding `outputToken` → `PaymentPreferenceMismatch`).
    7. If `sender == settlement`: `tstore(LOCKED_PAYEE_SLOT, payee)`, `tstore(LOCKED_INVOICE_SLOT, invoiceId)`, emit `NameBoundSwapAuthorized(node, payee, outputToken, uint256(params.amountSpecified), invoiceId)`.
    8. Return `(BaseHook.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0)`.
  - `consumeLockedPayee(bytes32 invoiceId) external returns (address payee)` *(only `settlement`)*: verifies `tload(LOCKED_INVOICE_SLOT) == invoiceId` and `payee != address(0)`, clears both slots to `0`, returns `payee`.
  - `previewResolvePayee(bytes calldata dnsName) external view returns (bytes32 node, address resolver, address payee, bytes memory paymentPref, bool active)`
- **Events:**
  - `event NameBoundSwapAuthorized(bytes32 indexed node, address indexed resolvedPayee, address indexed outputToken, uint256 exactAmountOut, bytes32 invoiceId)`
- **Custom Errors:**
  - `error UnauthorizedSettlement(address caller)` / `error ExactOutputRequired()` / `error NoEnsResolver(bytes dnsName)` / `error EmptyPayeeAddress(bytes32 node)` / `error PayeePausedOrRevoked(bytes32 node)` / `error MalformedPaymentPreference(bytes32 node)` / `error PaymentPreferenceMismatch(bytes32 node, address outputToken)` / `error LockedPayeeMismatch(bytes32 expectedInvoice, bytes32 actualInvoice)`

### 2.2 `VouchSettlement.sol` (~180 LOC)
Implements `IUnlockCallback`. Single settlement entry point for autonomous buyer agents.

- **EIP-712 Permit2 Witness Constants (Hardened per Opus Critic #12):**
  - `VOUCH_WITNESS_TYPE_STRING = "VouchWitness witness)TokenPermissions(address token,uint256 amount)VouchWitness(bytes32 payeeDnsNameHash,bytes32 invoiceId,address tokenOut,uint256 exactAmountOut,bytes32 poolId,address poolHooks)"`
    *(Pins `tokenOut` AND `poolId` in addition to `payeeDnsNameHash`, preventing a rogue submitter from substituting an illiquid pool to drain `maxAmountIn`!)*
  - `VOUCH_WITNESS_TYPEHASH = keccak256("VouchWitness(bytes32 payeeDnsNameHash,bytes32 invoiceId,address tokenOut,uint256 exactAmountOut,bytes32 poolId,address poolHooks)")`
- **External / Public Functions:**
  - `payByName(PayByNameParams calldata p, ISignatureTransfer.PermitTransferFrom calldata permit, address buyer, bytes calldata permitSig) external returns (address resolvedPayee, uint256 amountInSpent)`
    - `struct PayByNameParams { bytes dnsName; bytes32 invoiceId; PoolKey poolKey; bool zeroForOne; uint256 exactAmountOut; uint160 sqrtPriceLimitX96; }`
    - **Strict Check Order (Opus Critics #5, #6, #8):**
      1. Derive `inputToken = Currency.unwrap(p.zeroForOne ? p.poolKey.currency0 : p.poolKey.currency1)` and `outputToken = Currency.unwrap(p.zeroForOne ? p.poolKey.currency1 : p.poolKey.currency0)`.
      2. Require `!settledInvoices[p.invoiceId]` (else revert `InvoiceAlreadySettled(p.invoiceId)`).
      3. **Run `_enforceUrc5(outputToken, p.poolKey)` FIRST** (using `ERC165Checker.supportsInterface(outputToken, IVENUE_POLICY_ID)`; if `Enforced` and `!venueAllowed(address(poolManager), poolId, false)`, revert `VenueNotAllowed(address(poolManager), poolId, false)` — so unauthorized copycat pools reliably revert `VenueNotAllowed`!).
      4. Require `address(p.poolKey.hooks) == address(vouchHook)` (else revert `InvalidHookPool`).
      5. Require `permit.permitted.token == inputToken` (else revert `TokenMismatch`).
      6. **Checks-Effects-Interactions:** Set `settledInvoices[p.invoiceId] = true` BEFORE external Permit2 / `PoolManager.unlock` calls!
      7. Pull up to `permit.permitted.amount` via `PERMIT2.permitWitnessTransferFrom(...)` with witness hashing `(keccak256(p.dnsName), p.invoiceId, outputToken, p.exactAmountOut, PoolId.unwrap(p.poolKey.toId()), address(vouchHook))`.
      8. Call `poolManager.unlock(abi.encode(p, buyer, permit.permitted.amount))`.
      9. Emit `PaidByName(...)` and return `(resolvedPayee, amountInSpent)`.
  - `unlockCallback(bytes calldata data) external returns (bytes memory)` *(only `poolManager`)*:
    - Calls `BalanceDelta delta = poolManager.swap(p.poolKey, SwapParams(p.zeroForOne, int256(p.exactAmountOut), p.sqrtPriceLimitX96), abi.encode(p.dnsName, p.invoiceId))`.
    - Computes exact `amountInActual` and `actualOut` from `delta.amount0()` / `delta.amount1()` depending on `p.zeroForOne`:
      - Require **`actualOut == p.exactAmountOut`** (else revert `PartialFill(actualOut, p.exactAmountOut)` — Opus Critic #8!).
      - Require `amountInActual <= maxAmountIn` (else revert `SlippageExceeded(amountInActual, maxAmountIn)`).
    - Reads `address payee = vouchHook.consumeLockedPayee(p.invoiceId)`.
    - **Correct v4 Settlement Sequence (Opus Critic #8):**
      1. `poolManager.sync(currencyIn);`
      2. `IERC20(inputToken).safeTransfer(address(poolManager), amountInActual);`
      3. `poolManager.settle();`
      4. `poolManager.take(currencyOut, payee, actualOut);`
      5. If `maxAmountIn > amountInActual`: `IERC20(inputToken).safeTransfer(buyer, maxAmountIn - amountInActual);`
  - `checkVenueAllowed(address token, PoolKey calldata poolKey) external view returns (bool enforcesUrc5, bool allowed)`
  - `settledInvoices(bytes32 invoiceId) external view returns (bool)`
- **Events:**
  - `event PaidByName(bytes32 indexed node, address indexed resolvedPayee, address indexed buyer, address tokenIn, uint256 amountIn, address tokenOut, uint256 exactAmountOut, bytes32 invoiceId)`
- **Custom Errors:**
  - `error InvoiceAlreadySettled(bytes32 invoiceId)` / `error VenueNotAllowed(address venue, PoolId poolId, bool inbound)` / `error InvalidHookPool(address got, address expected)` / `error TokenMismatch(address permitToken, address poolInputToken)` / `error PartialFill(uint256 gotOut, uint256 expectedOut)` / `error SlippageExceeded(uint256 requiredIn, uint256 maxIn)` / `error OnlyPoolManager()`

### 2.3 `AddrTimelockGuard.sol` (~105 LOC)
Guards `ROLE_SET_ADDRESS` (+ `ROLE_SET_ADDRESS_ADMIN` & `ROLE_UPGRADE`) on `SellerResolver` so a compromised owner key cannot silently redirect payments.

- **Constructor:** `constructor(IPermissionedResolver _resolver, address _owner, address _sentinel, uint64 _delaySeconds)` *(Sepolia demo delay: `60`s; production `86400`–`172800`s, explicitly labeled).*
- **External / Public Functions:**
  - `proposeAddrRotation(bytes calldata dnsName, uint256 coinType, address newAddr) external onlyOwner returns (bytes32 rotationId)`
  - `vetoRotation(bytes32 rotationId) external onlySentinel`
  - `executeAddrRotation(bytes32 rotationId) external` *(checks `block.timestamp >= executeAfter && !vetoed && !executed`, marks executed, calls `resolver.setAddress(dnsName, coinType, abi.encodePacked(newAddr))`)*
  - `getPendingRotation(bytes32 rotationId) external view returns (Rotation memory)`
- **Events & Errors:** `AddrRotationProposed`, `AddrRotationVetoed`, `AddrRotationExecuted`; `OnlyOwner`, `OnlySentinel`, `RotationNotFound`, `RotationAlreadyFinalized`, `TimelockNotExpired`, `ZeroAddress`.

### 2.4 Libraries & Sepolia Test Fixtures (~200 LOC)
- **`ENSv2ReaderLib.sol` + `ENSIP31ParserLib.sol` (~110 LOC):** Reproduces the pre-kickoff Sepolia fork read benchmark's ~74.1k-gas `findResolver` + `IExtendedResolver.resolve(multicall)` path **directly inside the repo** (`forge test --gas-report`), plus strict ERC-7930 V1 parsing & fuzz tests.
- **`VouchVenueToken.sol` (~70 LOC, `ERC20 + ERC165 + IVenuePolicy`):** Implements normative URC-5 `IVenuePolicy` (`venueEnforcement() = Enforced`), paired with `MockUSDC` (`0x240b...14aa`, sorted `currency0 < currency1`!) across **three** initialized Sepolia v4 pools:
  1. **Canonical VouchHook Pool** (`fee = 3000, tickSpacing = 60, hooks = VouchHook`) — `venueAllowed == true`.
  2. **Unauthorized Hooked Copycat Pool** (`fee = 10000, tickSpacing = 200, hooks = VouchHook`) — `venueAllowed == false` (proves `VenueNotAllowed` fires even on a hooked pool!).
  3. **Unauthorized Hookless Copycat Pool** (`fee = 3000, tickSpacing = 60, hooks = address(0)`) — `venueAllowed == false` (proves `payByName` stops hookless vampire pools with `VenueNotAllowed`!).
- **`ERC8004IdentityRegistry.sol` (~45 LOC):** Minimal ERC-8004-compatible `IdentityRegistry` deployed on Sepolia storing `agentURI(agentId)` pointing **back** to `seller.<fleet>.eth` (so ENSIP-25 verification is genuinely **bidirectional**, fixing Opus Critic's ENSIP-25 gap; openly labeled as a Sepolia test registry unless ENS announces an official Sepolia ERC-8004 deployment at Friday's workshop).

---

## 3. The 3-Name ENSv2 Fleet, EAC Delegation & ENSIP-25/26/28/31 Records

**Setup Order (Opus Critic #4 — CRITICAL):**
1. Deploy `UserRegistry`, `SellerResolver`, and `OpsResolver` proxies via `VerifiableFactory` (`0xda70...2991`) **FIRST**.
2. Mint `MockUSDC` (`0x240b...14aa`) and `approve(ETHRegistrar, ...)` **SECOND**.
3. Call `ETHRegistrar.makeCommitment(label, owner, secret, userRegistry, opsResolver, duration, bytes32(0))` → `commit(commitment)` → wait `>= 60s` → `register(...)` **THIRD**.

### 3.1 The 3 Subnames & Hardened EAC Role Matrix

| Subname (`UserRegistry`) | Owner & Registry Role Bitmap | Resolver | Delegated EAC Roles (via `grantSetterRoles` — NEVER `grantRoles`!) | What It CAN Edit | What It CANNOT Edit (Asserted in Fork Tests + Live Sepolia!) |
|---|---|---|---|---|---|
| **1. `seller.<fleet>.eth`** | `sellerEOA` (bitmap `0`) | `SellerResolver` | `sellerEOA` holds `ROLE_SET_TEXT` ONLY on `resource("agent-endpoint[mcp]")` | Own MCP endpoint URL | Cannot edit `addr`, `payment-preference`, or `vouch-status` (`EACUnauthorizedAccountRoles`) |
| **2. `pricing.<fleet>.eth`** | `pricingEOA` (bitmap `0`) | `OpsResolver` *(acts on `SellerResolver`)* | `pricingEOA` (resolved live as `addr(pricing.<fleet>.eth)` in UI!) holds `ROLE_SET_DATA` ONLY on `resource("payment-preference")` on `SellerResolver` | ONLY `seller`'s ENSIP-31 `payment-preference` | Cannot edit `seller`'s `addr` or `vouch-status` (asserted in fork tests + Beat 3 live revert!) |
| **3. `sentinel.<fleet>.eth`** | `sentinelEOA` (bitmap `0`) | `OpsResolver` *(acts on `SellerResolver` + `AddrTimelockGuard` + `UserRegistry`)* | `ROLE_SET_DATA` ONLY on `resource("vouch-status")` on `SellerResolver` + `sentinel` role on `AddrTimelockGuard` + `ROLE_UNREGISTER` on `UserRegistry` | Autonomously vetoes unknown `addr` rotations, pauses `seller`, or prunes compromised subname | Cannot rotate `addr` or edit `payment-preference` |
| **`AddrTimelockGuard`** | Governance Contract | Acts on `SellerResolver` | Holds `ROLE_SET_ADDRESS` + `ROLE_SET_ADDRESS_ADMIN` + `ROLE_UPGRADE` on `SellerResolver` (direct owner `ROLE_SET_ADDRESS` & admin revoked!) | Executes `setAddress(seller, 60, newTreasury)` ONLY after timelock expires un-vetoed | Remaining `UserRegistry` root authority documented honestly in README `"Limits, Honestly"` (or also handed to `AddrTimelockGuard`) |

### 3.2 Complete ENSIP-25 / 26 / 28 / 31 Records & Live Client Verification
- **ENSIP-1 `addr` (coinType `60`):** Fleet Treasury address — ONLY payment target.
- **ENSIP-31 `data("payment-preference")`:** Concatenated ERC-7930 V1 bytes (`VouchVenueToken` and/or `MockUSDC` on Sepolia `0xaa36a7`), parsed & enforced on-chain inside `VouchHook.beforeSwap`.
- **ENSIP-26 `text("agent-context")` & `text("agent-endpoint[mcp]")`:** Points to live `/api/mcp` invoice server queried dynamically by the Buyer Agent.
- **ENSIP-25 `text("agent-registration[<erc7930-reg>][1]") = "1"`:** **Bidirectionally verified** — UI reads both ENSv2 text record AND `ERC8004IdentityRegistry.agentURI(1)` pointing back to `seller.<fleet>.eth`.
- **ENSIP-28 `data("accounts[11155111]")` & `data("accounts[11155111][0x<sellerOpLower>]")`:** UI runs real **client-side EIP-712 `verifyTypedData`** against Sepolia domain separator `0x0e8de794...19cd6` and `Consent` typehash `0x8dff32c1...a94d`, displaying a verified `"Operated Account (NOT a payment address)"` badge!
- **Arbitrary-Name Resolution Proof (Opus Critic):** UI includes a free-text input box + `pnpm resolve <any-name.eth>` CLI calling Sepolia `UniversalResolverProxy` (`0xeEeE...EeEe`) directly—making `"no hard-coded values"` instantly provable by any judge.

---

## 4. The 4 Demo Beats (`2:40` Total, Human Voice, Zero TTS)

*(State-safety rule per Opus Critic #18: Beat 2 dynamically reads whatever `payment-preference` is currently live on Sepolia, Beat 3 cleanly restores `payment-preference` or toggles cleanly between `VGT` and `MockUSDC`, Beat 4's rogue rotation points at a controlled secondary wallet AND is auto-vetoed by the running Sentinel watcher!)*

| Time | Beat & Upper-Left Chapter Card | Live On-Screen Proof (Zero-Wallet Sepolia Sandbox) |
|---|---|---|
| **`0:00–0:20`** | **Cold Open + Beat 1: Raw Addresses & Unauthorized Pools** `[1. Why Unattended Agents Pay Wrong Addresses & Copy Pools]` | Shows Uniswap `pay-with-any-token` `AskUserQuestion` gate + [ERC-8478](https://ethereum-magicians.org/t/erc-8478-x402-payee-verification-for-erc-8004-agents/30137) (`5,570/5,575` `payTo != agentWallet`) + [OneSource](https://tsr.onesource.io/protocol/launchpad) (`41` unauthorized URC-5 pools). Clicks **`Attempt Unauthorized Copycat Pool`** → `VouchSettlement.payByName` immediately reverts **`VenueNotAllowed`** (real mined Sepolia reverted TxID, sent with explicit `gas: 500_000n`!). |
| **`0:20–1:05`** | **Beat 2: Live AI Buyer Agent → MCP → `VouchHook.beforeSwap`** `[2. Agent Signs ENS Name -> Hook Enforces ENSv2 + ENSIP-31]` | Opens live Inspector reading `seller.<fleet>.eth` from `0xeEeE...EeEe` (showing live `addr`, `ENSIP-31`, bidirectional `ENSIP-25`, verified `ENSIP-28` EIP-712 badge, and `addr(pricing.<fleet>.eth) == hasRoles` link). Clicks **`Run Buyer Agent`**: agent resolves `agent-endpoint[mcp]`, fetches live invoice from `/api/mcp`, signs Permit2 witness pinning `keccak256(dnsName) + tokenOut + poolId`, `VouchSettlement.payByName` passes URC-5, `VouchHook.beforeSwap` resolves ENSv2 in ~74k gas & attests recipient, swap settles on Sepolia (live Blockscout link + immediate replay reverts `InvoiceAlreadySettled`). |
| **`1:05–1:50`** | **Beat 3: ENSv2 EAC Delegation & Live Asset Switch** `[3. Pricing Agent Flips Asset; Blocked From Stealing Treasury]` | Clicks **`Pricing Agent: Switch ENSIP-31 Asset`** (`pricing.<fleet>.eth` writes `data("payment-preference")` via delegated `ROLE_SET_DATA`) → swapping into the old asset now **reverts inside `VouchHook.beforeSwap`** (`PaymentPreferenceMismatch`, ERC-7751 decoded!). Next click: **`Pricing Agent Tries to Hijack addr`** → `SellerResolver` **reverts `EACUnauthorizedAccountRoles`** (real mined reverted TxID!). |
| **`1:50–2:40`** | **Beat 4: Timelock + Autonomous Sentinel Veto & Close** `[4. Autonomous Sentinel Vetoes Rogue Treasury Rotation]` | Compromised owner key queues a rogue treasury `addr` rotation in `AddrTimelockGuard` (`60s DEMO / 24h PROD`); the autonomous `sentinel.<fleet>.eth` watcher detects the unknown target and calls `vetoRotation()` on-chain → treasury untouched! Quick 12s flash of the generic `Uniswap/uniswap-ai` PR, root `FEEDBACK.md` (repo-local `forge test --gas-report` numbers), and live URL + closer: *"Even if a prompt-injected buyer gets a spoofed address AND the seller's pricing key is compromised, neither can redirect a single wei. This is VouchHook."* |

---

## 5. Judge-First `README.md` Outline

```markdown
# VouchHook.eth — Name-Bound Uniswap v4 Settlement Over ENSv2

> **ENS & Uniswap Judges — Start Here (60-Second Verification):**
> - **Live Demo (Zero-Wallet Sepolia Sandbox + Arbitrary ENS Lookup):** https://<app>.vercel.app
> - **Demo Video (2:40, human voice, zero TTS):** https://youtu.be/...
> - **Uniswap Developer Feedback:** [FEEDBACK.md](./FEEDBACK.md) · Form submitted: ✅ ([proof](./docs/uniswap-feedback-form.png))
> - **Generic Ecosystem PR:** `Uniswap/uniswap-ai` (`pay-with-any-token` ENS + URC-5 pre-check): <PR URL>
> - **1-Command Verifiers:** `pnpm verify <txHash>` · `pnpm resolve <any-name.eth>`

## 1. Claim-to-Code & Live Sepolia TxID Table (Succeeded + Mined Reverted Txs)
| Claim | Contract & Exact Lines | Live Sepolia Explorer Proof |
|---|---|---|
| `VouchHook.beforeSwap` resolves ENSv2 `addr` + `ENSIP-31` (~74k gas, repo-measured) | `contracts/src/VouchHook.sol#Lxx-Lyy` | Succeeded TxID: `0x...` |
| Unauthorized copycat pool blocked by URC-5 in `payByName` | `contracts/src/VouchSettlement.sol#Lxx-Lyy` | Mined Reverted TxID (`VenueNotAllowed`): `0x...` |
| Wrong output token rejected by `ENSIP-31` inside `beforeSwap` | `contracts/src/VouchHook.sol#Lxx-Lyy` | Mined Reverted TxID (`PaymentPreferenceMismatch`): `0x...` |
| Retry double-charge blocked on-chain | `contracts/src/VouchSettlement.sol#Lxx-Lyy` | Mined Reverted TxID (`InvoiceAlreadySettled`): `0x...` |
| `pricing.<fleet>.eth` updates `ENSIP-31`, blocked from `setAddress` | `contracts/script/SetupENSv2.s.sol#Lxx-Lyy` | Succeeded `setData` + Mined Reverted `setAddress` TxIDs |
| Autonomous `sentinel.<fleet>.eth` vetoes queued `addr` rotation | `contracts/src/AddrTimelockGuard.sol#Lxx-Lyy` | Proposed TxID + Auto-Vetoed TxID |

## 2. Deployed Sepolia Addresses, ENSv2 Fleet & Fallback Receipt Panel
## 3. Architecture, Gas Report (`forge test --gas-report`) & Why This Is a v4 Hook
## 4. Limits, Honestly (Real vs. Fixture Table — Sepolia Test Token, 60s Demo Timelock, Hook-Attested/Settlement-Enforced Lock, Remaining Registry Trust)
## 5. Prize Qualification Checklists (ENS 11/11 + Uniswap 7/7)
## 6. Local Run, `Deployers` Unit/Fuzz Tests & Sepolia Fork Tests
## 7. AI Usage Attribution (`AI_USAGE.md` + scrubbed `docs/PLAN-pre-kickoff.md`)
```

---

## 6. Line-by-Line Mapping to ENS & Uniswap Prize Text & Qualification Rules

### 6.1 ENS Prize Mapping ([`ethglobal.com/events/agenticmarkets/prizes/ens`](https://ethglobal.com/events/agenticmarkets/prizes/ens))

| Brief Line / Hard Rule | Exact `VouchHook.eth` Implementation | Verification Artifact |
|---|---|---|
| *"a name others can find, verify, and pay"* | Real Buyer Agent resolves `ENSIP-26`, verifies `ENSIP-25/28`, pays via Permit2 name-witness → `VouchHook.beforeSwap` resolving live `addr` + `ENSIP-31`. | Beat 2 live TxID + Inspector UI |
| *"Manage your agent fleet as a subtree of your namespace"* | Dedicated Sepolia ENSv2 `UserRegistry` under `<fleet>.eth` hosting `seller`, `pricing`, `sentinel.<fleet>.eth` (plus optional Sat 4th-name prune/respawn). | Sepolia `UserRegistry` + `pnpm resolve` |
| *"Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent"* | `SellerResolver.grantSetterRoles(...)`: `pricing` (verified as `addr(pricing.<fleet>.eth)`) edits ONLY `payment-preference`; `seller` edits ONLY `agent-endpoint[mcp]`; `sentinel` edits ONLY `vouch-status`; `AddrTimelockGuard` holds `ROLE_SET_ADDRESS` + admin/upgrade. | Beat 3 succeeded `setData` + mined reverted `setAddress` TxIDs |
| *"Publish what an agent does and how to reach it over MCP or A2A"* | Live `agent-context` & `agent-endpoint[mcp]` (ENSIP-26) pointing to real `/api/mcp` invoice endpoint invoked by Buyer Agent. | Live resolver read + `/api/mcp` log |
| *"link its name to its entry in an onchain agent registry"* | Bidirectional `ENSIP-25`: `agent-registration[<erc7930-reg>][1] = "1"` + `ERC8004IdentityRegistry.agentURI(1)` pointing back to `seller.<fleet>.eth`. | Live bidirectional check in UI |
| *"list the accounts it operates with each account's signed consent"* | Live `accounts[11155111]` + EIP-712 consent proof (ENSIP-28) **verified live in UI via `verifyTypedData`** against Sepolia domain separator `0x0e8de794...`, explicitly NOT paid. | Live UI EIP-712 verification badge |
| *"declare which assets and chains it prefers to be paid in"* | Live ERC-7930 binary `payment-preference` (ENSIP-31), parsed & enforced **on-chain** inside `VouchHook.beforeSwap`. | Beat 2 succeeded + Beat 3 mismatch revert TxID |
| *"not just a cosmetic add-on"* | Removing ENSv2 breaks `VouchHook.beforeSwap` completely (fails closed with `NoEnsResolver` / `EmptyPayeeAddress`). | `VouchHook.sol` + Foundry tests |
| *"registered on Sepolia or Mainnet and resolve"* | All names registered on Sepolia ENSv2 (`ETHRegistrar 0xf633...a3d3`, `RootRegistry 0xb458...c43f`), resolving via `0xeEeE...EeEe` (explicitly passed to `viem`). *(Mainnet bonus forfeited under `$0` spend rule.)* | `pnpm resolve` + live UI |
| *"no hard-coded values"* | All reads hit `0xeEeE...EeEe` dynamically + free-text arbitrary ENS lookup box proves live resolution for any `.eth` name. | Arbitrary lookup box + source audit |
| *"working live demo link ... a video alone won't qualify"* + open-source repo | Public Vercel URL with async-polling 1-click Sepolia sandbox + pre-executed fallback TxID panel (so UI never breaks during 120h judging) + public GitHub repo. | Incognito live URL + 120h monitoring |

### 6.2 Uniswap Foundation Prize Mapping ([`ethglobal.com/events/agenticmarkets/prizes/uniswap-foundation`](https://ethglobal.com/events/agenticmarkets/prizes/uniswap-foundation))

| Brief Line / Hard Rule | Exact `VouchHook.eth` Implementation | Verification Artifact |
|---|---|---|
| *"any part of the Uniswap stack, including the Uniswap API, the Uniswap AMM (v2, v3, or v4), CCA, or any other Uniswap protocol"* | Live Sepolia Uniswap v4 `PoolManager` (`0xE03A...3543`) exact-output swaps + `Permit2` (`0x0000...BA3`) `permitWitnessTransferFrom` + `V4Quoter` (`0x68aFa8...8244`) + `URC-5` (`IVenuePolicy`). | Verified Sepolia swap TxIDs |
| *"new v4 hooks, extensions or improvements to official Uniswap repositories, and tooling or solutions built for the broader ecosystem"* | (1) **New custom v4 hook:** `VouchHook.sol` (`BEFORE_SWAP_FLAG`, `@openzeppelin/uniswap-hooks`, guaranteeing LPs verified name-bound payments); (2) **Generic official repo PR:** PR to `Uniswap/uniswap-ai` (`pay-with-any-token` adding generic ENS resolution + URC-5 `venueAllowed` pre-check, zero `VouchHook` lock-in); (3) **Ecosystem tooling:** reusable `ENSv2ReaderLib` + `ENSIP31ParserLib` + URC-5 Last Call post on `gov.uniswap.org/t/26307`. | `VouchHook.sol` + GitHub PR URL + forum link |
| *Public open-source GitHub repository* | Public repo created after Thu `22:30 IST`, granular commits per contract/test, `AI_USAGE.md`, scrubbed `docs/PLAN-pre-kickoff.md`. | GitHub repo URL |
| *`README` pointing to relevant contracts and lines of code* + real TxIDs | Line-10 verification table mapping every claim → `file.sol#Lxx-Lyy` → live succeeded & mined reverted Sepolia TxIDs. | `README.md` |
| *Root `FEEDBACK.md` file* | Forensic engineering DX report backed by **repo-local `forge test --gas-report`** (74k vs 103k ENSv2 read, ERC-7751 wrapped error decoding `0x90bfb865`, `v4-periphery` `BaseHook` removal → `@openzeppelin/uniswap-hooks`, URC-5 multi-hop/legacy gaps, `V4Quoter` quirks). | Root `FEEDBACK.md` |
| *Completed [Uniswap Developer Feedback Form](https://developers.uniswap.org/hackathon-feedback) linking `FEEDBACK.md`* | Submitted by Sun `18:30 IST` + confirmation screenshot committed to `docs/uniswap-feedback-form.png`. | Form confirmation screenshot |
| *Automated tests + clean 2–4 min video (`<=3m`, no TTS)* | BOTH local `Deployers`-based Foundry unit/fuzz tests AND Sepolia fork tests (decoding ERC-7751 inner errors!) + `2:40` human-voiced video recorded by Sun `18:00 IST`. | `forge test` output + video URL |


---

<!-- BEGIN 02-reference-pack.md -->

# VouchHook.eth — Verified Sepolia Reference Pack (Read Live `2026-12-03`)

Every contract address below was verified live on **Ethereum Sepolia (`chainId = 11155111`)** via read-only JSON-RPC `eth_getCode` against `https://ethereum-sepolia-rpc.publicnode.com` at **block `12,262,493`** on `2026-12-03` (`10:22 UTC` / `15:52 IST`) AND cross-checked against the official documentation URLs opened today. Anything not directly verified is explicitly marked **`[UNVERIFIED]`**.

---

## 1. ENSv2 Contracts on Sepolia (Live Verified)

**Primary Docs Read Today:** [`https://docs.ens.domains/learn/deployments`](https://docs.ens.domains/learn/deployments)  
**Pinned Deployment Commit (live on Sepolia today):** `ensdomains/contracts-v2` @ [`07e55a056f5b6a9c90119f501bdd05714e67dddd`](https://github.com/ensdomains/contracts-v2/tree/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia)  
*(WARNING: Do **NOT** use `contracts/docs/addresses/sepolia.md` in `contracts-v2` — it is stale from June 2026 and lists dead registry addresses! Confirmed in the pre-kickoff Sepolia fork read benchmark (pre-kickoff study).)*

| Contract | Verified Sepolia Address | Live `code_bytes` (`#12262493`) | Verified ABI / Deployment JSON URL (Read Today) |
|---|---|---:|---|
| **UpgradableUniversalResolverProxy** *(canonical read entry point)* | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` | `2,491` | [`UpgradableUniversalResolverProxy.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/UpgradableUniversalResolverProxy.json) |
| **UniversalResolverV2** *(implementation)* | `0x24e1d8e068620b647ca097f961a61055f4f42d72` | `18,792` | [`UniversalResolverV2.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/UniversalResolverV2.json) |
| **RootRegistry** | `0xb458d6a3a77919449d03e7a6903c26827c1ec43f` | `16,000` | [`RootRegistry.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/RootRegistry.json) |
| **ETHRegistry** | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` | `16,000` | [`ETHRegistry.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/ETHRegistry.json) |
| **ETHRegistrar** | `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3` | `8,037` | [`ETHRegistrar.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/ETHRegistrar.json) |
| **VerifiableFactory** *(deploy proxies)* | `0xda70306c98e97ece36f997a21368e53298572991` | `1,524` | [`VerifiableFactory.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/VerifiableFactory.json) |
| **UserRegistryImpl** *(fleet subregistry impl)* | `0x9bd8a88719068d09ecee662f36c0e3856708366a` | `18,982` | [`UserRegistryImpl.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/UserRegistryImpl.json) |
| **PermissionedResolverImpl** *(EAC resolver impl)* | `0x115eb53f0c60696633855f90b138178fb40b2b2c` | `15,608` | [`PermissionedResolverImpl.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/PermissionedResolverImpl.json) |
| **PublicResolverV2** | `0xdc4a563d00f5c3012b699794eb9e13a561be386f` | `14,327` | [`PublicResolverV2.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/PublicResolverV2.json) |
| **StandardRentPriceOracle** | `0x8196665d4ca7488b6474a9ec8e7d2719fb42263a` | `8,355` | [`StandardRentPriceOracle.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/StandardRentPriceOracle.json) |
| **ENSV1Resolver** *(v1 mirror)* | `0x322b7581ca210a69c6d0e0d7c88a7688d2789cb0` | `11,102` | [`ENSV1Resolver.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/ENSV1Resolver.json) |
| **MockUSDC** *(6 dec, freely mintable, accepted by RentOracle!)* | `0x240b0316df57887dbbe58b586508b19e633a14aa` | `4,309` | [`MockUSDC.json`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/deployments/sepolia/MockUSDC.json) |

### Exact Verified ENSv2 Signatures & Gotchas (Read Directly From Source & ABIs Today)
- **Source links:** [`PermissionedResolver.sol`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/src/resolver/PermissionedResolver.sol) · [`PermissionedResolverLib.sol`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/src/resolver/libraries/PermissionedResolverLib.sol) · [`RegistryRolesLib.sol`](https://github.com/ensdomains/contracts-v2/blob/07e55a056f5b6a9c90119f501bdd05714e67dddd/contracts/src/registry/libraries/RegistryRolesLib.sol)
- **CRITICAL GOTCHA #1 — `grantRoles()` IS DISABLED ON `PermissionedResolver` (`PermissionedResolver.sol#L295-L304`):** Calling `grantRoles(resource, roleBitmap, account)` ALWAYS reverts with `EACCannotGrantRoles`! You **MUST** call **`grantSetterRoles(bytes calldata setter, address account)`** passing the encoded setter calldata (e.g., `abi.encodeCall(IDataSetter.setData, ("", "payment-preference", ""))`, `abi.encodeCall(IAddressSetter.setAddress, ("", 60, ""))`, `abi.encodeCall(ITextSetter.setText, ("", "agent-endpoint[mcp]", ""))`).
- **CRITICAL GOTCHA #2 — DNS-encoded `bytes name` on all setters:**
  - `setAddress(bytes name, uint256 coinType, bytes addressBytes)`
  - `setData(bytes name, string key, bytes value)`
  - `setText(bytes name, string key, string value)`
  - `linkToNode(bytes sourceName, bytes32 targetNode)` / `linkToRecord(bytes sourceName, uint256 recordId)`
- **CRITICAL GOTCHA #3 — NEVER call `addr(bytes32)` or `data(bytes32,string)` directly on a `PermissionedResolver` proxy (the pre-kickoff Sepolia fork read benchmark (pre-kickoff study)):** Direct profile calls return `success=true` with **empty bytes**. Always use:
  1. `(address resolver, bytes32 node, ) = IUniversalResolver(0xeEeE...EeEe).findResolver(dnsName)`
  2. `bytes memory raw = IExtendedResolver(resolver).resolve(dnsName, abi.encodeCall(IMulticallable.multicall, (calls)))` (~74.1k gas, zero CCIP-Read!).
- **CRITICAL GOTCHA #4 — Exact EAC Role Bitmasks (`PermissionedResolverLib.sol` & `RegistryRolesLib.sol`, ALL verified verbatim from live commit `07e55a05...`):**
  - Resolver: `ROLE_SET_ADDRESS = 1 << 0`, `ROLE_SET_TEXT = 1 << 4`, `ROLE_SET_CONTENTHASH = 1 << 8`, `ROLE_SET_ABI = 1 << 12`, `ROLE_SET_INTERFACE = 1 << 16`, `ROLE_SET_NAME = 1 << 20`, `ROLE_SET_DATA = 1 << 24`, `ROLE_LINK = 1 << 28` (admin bits = `role << 128`).
  - Registry: `ROLE_REGISTRAR = 1 << 0`, `ROLE_REGISTER_RESERVED = 1 << 4`, `ROLE_SET_PARENT = 1 << 8`, `ROLE_UNREGISTER = 1 << 12`, `ROLE_RENEW = 1 << 16`, `ROLE_SET_SUBREGISTRY = 1 << 20`, `ROLE_SET_RESOLVER = 1 << 24`, `ROLE_CAN_TRANSFER_ADMIN = (1 << 28) << 128`, `ROLE_UPGRADE = 1 << 124` (admin bits = `role << 128`).
- **CRITICAL GOTCHA #5 — Key Signatures for Proxy Deploy & Registration (ALL verified verbatim from `PermissionedResolverImpl.json` & `UserRegistryImpl.json`):**
  - `VerifiableFactory.deployProxy(address implementation, uint256 salt, bytes data) -> (address)`
  - `PermissionedResolver.initialize(Grant[] grants, bytes[] calls)` where **`struct Grant { address account; uint256 roleBitmap; }`** (verified field order: `account` first, `roleBitmap` second!).
  - `UserRegistry.initialize(Grant[] grants)` + `register(string label, address owner, IRegistry registry, address resolver, uint256 roleBitmap, uint64 expiry) -> (uint256 tokenId)` + `unregister(uint256 tokenId)`.
  - `ETHRegistrar`: `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) -> (bytes32)` → `commit(bytes32)` → wait `>= 60s` (`MIN_COMMITMENT_AGE`) → `register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) -> (uint256)`.
- **CRITICAL GOTCHA #6:** Compile with `auto_detect_solc = true` and `evm_version = "cancun"` in `foundry.toml` (Shanghai reverts `[NotActivated]`; do NOT pin a global `solc = "0.8.28"` because `v4-core` `PoolManager.sol` uses `pragma 0.8.26`!). **Never** pass `.eth` strings directly to `cast send` (Foundry resolves `.eth` args to `0x...` before ABI encoding!).
- **CRITICAL GOTCHA #7 — `viem` Defaults to ENSv1 Universal Resolver:** Always pass `universalResolverAddress: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"` explicitly to every `viem` ENS action (`getEnsAddress`, `getEnsText`, `getEnsResolver`, or `readContract` calls)!
- **CRITICAL GOTCHA #8 — Registration Sequencing:** `ETHRegistrar.makeCommitment(...)` hashes both `subregistry` and `resolver`, so ALWAYS deploy `UserRegistry` + `OpsResolver`/`SellerResolver` proxies via `VerifiableFactory` FIRST, `MockUSDC.approve(ETHRegistrar, ...)` SECOND, and `makeCommitment` → `commit` → wait `>=60s` → `register` THIRD!

---

## 2. Uniswap v4 & Permit2 Contracts on Sepolia (Live Verified)

**Primary Docs Read Today:** [`https://developers.uniswap.org/docs/protocols/v4/deployments`](https://developers.uniswap.org/docs/protocols/v4/deployments)

| Contract | Verified Sepolia Address | Live `code_bytes` (`#12262493`) | Official Source / ABI URL (Read Today) |
|---|---|---:|---|
| **PoolManager** | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` | `24,009` | [`Uniswap/v4-core/src/PoolManager.sol`](https://github.com/Uniswap/v4-core/blob/main/src/PoolManager.sol) · [`IPoolManager.sol`](https://github.com/Uniswap/v4-core/blob/main/src/interfaces/IPoolManager.sol) |
| **PositionManager** | `0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4` | `23,877` | [`Uniswap/v4-periphery/src/PositionManager.sol`](https://github.com/Uniswap/v4-periphery/blob/main/src/PositionManager.sol) |
| **Universal Router (v2.0)** | `0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b` | `19,540` | [`Uniswap/universal-router`](https://github.com/Uniswap/universal-router) |
| **Universal Router 2.1.1** | `0x7dfd4f31be6814d2906bde155c3e1b146eac1468` | `24,546` | [`developers.uniswap.org/docs/protocols/v4/deployments`](https://developers.uniswap.org/docs/protocols/v4/deployments) |
| **Universal Router 2.1.2** | `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3` | `24,380` | [`developers.uniswap.org/docs/protocols/v4/deployments`](https://developers.uniswap.org/docs/protocols/v4/deployments) |
| **StateView** | `0xe1dd9c3fa50edb962e442f60dfbc432e24537e4c` | `3,531` | [`Uniswap/v4-periphery/src/lens/StateView.sol`](https://github.com/Uniswap/v4-periphery/blob/main/src/lens/StateView.sol) |
| **V4Quoter** | `0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244` | `6,118` | [`Uniswap/v4-periphery/src/lens/V4Quoter.sol`](https://github.com/Uniswap/v4-periphery/blob/main/src/lens/V4Quoter.sol) |
| **ReservesLens** | `0x0000001b173C3bbF3984D417d8614E3eed34865B` | `14,142` | [`developers.uniswap.org/docs/protocols/v4/deployments`](https://developers.uniswap.org/docs/protocols/v4/deployments) |
| **PoolSwapTest** *(helper)* | `0x9b6b46e2c869aa39918db7f52f5557fe577b6eee` | `6,950` | [`Uniswap/v4-core/src/test/PoolSwapTest.sol`](https://github.com/Uniswap/v4-core/blob/main/src/test/PoolSwapTest.sol) |
| **PoolModifyLiquidityTest** *(seeding liquidity)* | `0x0c478023803a644c94c4ce1c1e7b9a087e411b0a` | `6,050` | [`Uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol`](https://github.com/Uniswap/v4-core/blob/main/src/test/PoolModifyLiquidityTest.sol) |
| **Permit2** | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | `9,152` | [`Uniswap/permit2/src/interfaces/ISignatureTransfer.sol`](https://github.com/Uniswap/permit2/blob/main/src/interfaces/ISignatureTransfer.sol) |
| **Deterministic CREATE2 Deployer** | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | `69` | Used automatically by `forge script` `new VouchHook{salt: s}(...)` |
| **Sepolia WETH / Circle USDC** *(reference)* | `0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14` / `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` | `3,124` / `1,798` | Note: use freely mintable `MockUSDC` (`0x240b...14aa`) + `MockDAI` (`0xf6fa...572b`) + `VGT` fixture for zero-cost Sepolia pool liquidity! |

*(Verified note: `0x61b3f2011a92d183c7dbadbda940a7555cf92277` — an older V4Quoter address seen in stale blog posts — has **`code_bytes = 0`** on Sepolia today! Always use `0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244`.)*

### Verified v4 Core Sign Conventions, Settlement Order & Permit2 Witness Signature
- **`SwapParams` ([`PoolOperation.sol`](https://raw.githubusercontent.com/Uniswap/v4-core/main/src/types/PoolOperation.sol)):** `amountSpecified < 0` = **exactIn**; `amountSpecified > 0` = **exactOut** (`VouchHook` enforces `amountSpecified > 0`). Derive `outputToken = Currency.unwrap(params.zeroForOne ? key.currency1 : key.currency0)` and always sort `currency0 < currency1` on pool init.
- **v4 Settlement Order inside `unlockCallback`:** `poolManager.sync(currencyIn)` **BEFORE** ERC-20 `safeTransfer(address(poolManager), amountInActual)` → `poolManager.settle()` → `poolManager.take(currencyOut, payee, actualOut)` (and assert `actualOut == exactAmountOut`; use `TickMath.MIN_SQRT_PRICE + 1` / `MAX_SQRT_PRICE - 1`).
- **ERC-165 Safe Check:** Always use OpenZeppelin's **`ERC165Checker.supportsInterface`** for URC-5 detection so plain ERC-20s like `MockUSDC` never revert!
- **Hook Flag Bitmasks ([`Hooks.sol`](https://raw.githubusercontent.com/Uniswap/v4-core/main/src/libraries/Hooks.sol)):** `ALL_HOOK_MASK = (1 << 14) - 1 = 0x3FFF`; `BEFORE_SWAP_FLAG = 1 << 7 = 0x0080`. Mine CREATE2 salt against `0x4e59b448...56C` so `uint160(hookAddr) & 0x3FFF == 0x0080`, pre-computing `VouchSettlement` via `vm.computeCreateAddress(deployer, nonce + 1)` to avoid circular constructor dependency!
- **Permit2 `permitWitnessTransferFrom` ([`ISignatureTransfer.sol`](https://raw.githubusercontent.com/Uniswap/permit2/main/src/interfaces/ISignatureTransfer.sol)):**
  - Buyer wallet requires a one-time `ERC20.approve(0x000000000022D473030F116dDEE9F6B43aC78BA3, type(uint256).max)`.
  - Relayer MUST generate fresh random unordered nonces per call to avoid `InvalidNonce`.
  ```text
  permitWitnessTransferFrom(
      PermitTransferFrom memory permit,         // { TokenPermissions{token, amount}, nonce, deadline }
      SignatureTransferDetails calldata details,// { to, requestedAmount }
      address owner,
      bytes32 witness,                          // hashes (dnsNameHash, invoiceId, tokenOut, exactAmountOut, poolId, poolHooks)
      string calldata witnessTypeString,        // MUST list nested structs alphabetically incl. TokenPermissions
      bytes calldata signature
  )
  ```

---

## 3. Canonical Hook Base (CRITICAL `v4-periphery` Update Verified Today)

- **`Uniswap/v4-periphery` `BaseHook.sol`:** **404 / REMOVED** from `Uniswap/v4-periphery/main` (verified live `2026-12-03` on both `src/utils/BaseHook.sol` and `src/base/hooks/BaseHook.sol`).
- **Canonical Hook Base (Verified Live Today):** **[`@openzeppelin/uniswap-hooks/src/base/BaseHook.sol`](https://github.com/OpenZeppelin/uniswap-hooks/blob/master/src/base/BaseHook.sol)** (v1.3.0, 345 lines, `pragma solidity ^0.8.26`), which is the exact import used by Uniswap Foundation's official starter [`uniswapfoundation/v4-template/src/Counter.sol`](https://github.com/uniswapfoundation/v4-template/blob/main/src/Counter.sol)!
- **Zero-Dependency Alternative:** Implement [`IHooks`](https://github.com/Uniswap/v4-core/blob/main/src/interfaces/IHooks.sol) directly (as done in Uniswap's own [`CanonicalFlowHook.sol`](https://github.com/Uniswap/URCs/blob/main/assets/urc-5/src/CanonicalFlowHook.sol), 192 lines). Both work cleanly; `@openzeppelin/uniswap-hooks` via `v4-template` gives `HookMiner` and `BaseHook` out of the box.

---

## 4. URC-5 Text & Reference Suite (Verified Live Today)

- **Normative Spec (Last Call until `2026-12-07`):** [`https://github.com/Uniswap/URCs/blob/main/URCs/urc-5.md`](https://github.com/Uniswap/URCs/blob/main/URCs/urc-5.md) (386 lines, author `0xBeans`, forum [`https://gov.uniswap.org/t/urc-5-token-venue-policy/26307`](https://gov.uniswap.org/t/urc-5-token-venue-policy/26307)).
- **CC0 Reference Suite (Verified Live Today):** [`https://github.com/Uniswap/URCs/tree/main/assets/urc-5`](https://github.com/Uniswap/URCs/tree/main/assets/urc-5)
  - [`IVenuePolicy.sol`](https://github.com/Uniswap/URCs/blob/main/assets/urc-5/src/IVenuePolicy.sol) (CC0-1.0):
    - `error VenueNotAllowed(address venue, PoolId poolId, bool inbound)`
    - `enum VenueEnforcement { Preferred, Enforced, Disabled }`
    - `function venueEnforcement() external view returns (VenueEnforcement)`
    - `function canonicalPool(PoolId poolId) external view returns (bool)`
    - `function venueAllowed(address venue, PoolId poolId, bool inbound) external view returns (bool)`
    - **ERC-165 Interface ID:** `IVenuePolicy.canonicalPool.selector ^ IVenuePolicy.venueAllowed.selector ^ IVenuePolicy.venueEnforcement.selector`
  - [`VenueGatedToken.sol`](https://github.com/Uniswap/URCs/blob/main/assets/urc-5/src/VenueGatedToken.sol) (153 LOC, CC0) & [`CanonicalFlowHook.sol`](https://github.com/Uniswap/URCs/blob/main/assets/urc-5/src/CanonicalFlowHook.sol) (192 LOC, CC0).
- **Important URC-5 Subtlety for `VouchSettlement`:** `inbound == true` means tokens owed **to** the venue (`PoolManager`), `inbound == false` means tokens owed **by** the venue (`PoolManager` paying output tokens to the resolved payee). Check `venueAllowed(address(poolManager), poolId, false)` for `currencyOut` (and `venueAllowed(address(poolManager), poolId, true)` for `currencyIn` if `currencyIn` also implements `IVenuePolicy`!).

---

## 5. ENSIP-25 / 26 / 28 / 31 Exact Specs & Sepolia Test Vectors (Read Live Today)

- **[`ENSIP-25`](https://github.com/ensdomains/ensips/blob/master/ensips/25.md):** `text` key `agent-registration[<erc7930-registry>][<agentId>]` = `"1"` (any non-empty string).
- **[`ENSIP-26`](https://github.com/ensdomains/ensips/blob/master/ensips/26.md):** `text` keys `agent-context` and `agent-endpoint[<protocol>]` (e.g. `agent-endpoint[mcp]`, `agent-endpoint[a2a]`).
- **[`ENSIP-28`](https://github.com/ensdomains/ensips/blob/master/ensips/28.md):**
  - `data("accounts[11155111]")` = `abi.encode(address account1, ...)` (32-byte words).
  - `data("accounts[11155111][0x<lowercase-40-hex>]")` = `abi.encode(uint256 expiresAt, bytes signature)`.
  - Sepolia EIP-712 domain separator (NO `verifyingContract`!): `0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6`.
  - `Consent` typehash: `0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d` over `Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)`.
  - **Normative rule:** *"An owned account is not a payment address... The name's address records remain its payment addresses."*
- **[`ENSIP-31`](https://github.com/ensdomains/ensips/blob/master/ensips/31.md):**
  - `data("payment-preference")` = concatenated ERC-7930 V1 entries (`E1 || E2 || ...`), NO delimiters.
  - **Verified Official Spec Test Vectors (must unit-test in Foundry!):**
    - Ethereum Mainnet USDC (27B): `0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`
    - Base USDC (28B): `0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913`
    - Native ETH Mainnet (7B): `0x00010000010100`
  - **Sepolia (`chainId = 11155111 = 0xaa36a7`, 3-byte chainRef) Test Vectors:**
    - Sepolia `MockUSDC` (`0x240b0316df57887dbbe58b586508b19e633a14aa`, 29B): `0x0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa`
    - Sepolia `MockDAI` (`0xf6fac8a58a0be13b9197f27c41b73162fe32572b`, 29B): `0x0001000003aa36a714f6fac8a58a0be13b9197f27c41b73162fe32572b`
    - Sepolia Native ETH (9B): `0x0001000003aa36a700`

---

- **CRITICAL URC-5 FIXTURE TRAP (Verified Live From `VenueGatedToken.sol` Today):** `Uniswap/URCs/assets/urc-5/src/VenueGatedToken.sol` requires **`pragma solidity 0.8.30`** AND hard-binds its transfer-flow accounting to Uniswap's own `CanonicalFlowHook` (`NotCanonicalHook` error!). Therefore, **do NOT blindly pair `VenueGatedToken` directly with `VouchHook` expecting its internal transfer gate to call `VouchHook`**! Either:
  1. Deploy our clean, minimal **`VouchVenueToken.sol`** (~70 LOC, `ERC20 + ERC165 + IVenuePolicy` implementing the exact URC-5 `IVenuePolicy` interface, declaring the `VouchHook` pool canonical and the hookless copycat pool disallowed), **and** optionally deploy Uniswap's untouched CC0 `VenueGatedToken` + `CanonicalFlowHook` as a separate read-only URC-5 interop test fixture; OR
  2. Compile the repo with `solc = "0.8.30"` and have `VouchHook` implement the canonical flow notification if reusing `VenueGatedToken`. Option (1) is far cleaner, zero risk, and 100% honest when labeled `URC-5 TEST TOKEN`.

---

## 6. Explicitly Unverified Items (Verify in Hours 0–1 After Kickoff)
1. **Canonical Sepolia ERC-8004 Registry (`[UNVERIFIED / ABSENT]`):** ENSIP-25's example `0x8004A169...a432` has 0 code on Sepolia; if ETHGlobal/ENS announces an official Sepolia ERC-8004 registry at tonight's kickoff or Friday's ENS workshop (`20:30 IST`), point `ENSIP-25` at it—otherwise keep our openly labeled `MockAgentRegistry`.
2. **Exact `VouchHook` total swap gas on Sepolia fork (`[UNVERIFIED — measure at H+2]`):** the pre-kickoff Sepolia fork read benchmark measured `74,135` gas for 2 reads (`addr` + `data`); adding `vouch-status` (3rd read in same `multicall`) + `ENSIP31ParserLib` + `tstore` + v4 exact-output swap + Permit2 witness is estimated at `~260k–360k` total gas (measure & report exact delta in `FEEDBACK.md`!).
3. **Permit2 Sepolia `DOMAIN_SEPARATOR()` & `VouchSettlement` exact-output rounding edge (`[UNVERIFIED — fork-test at H+2]`):** Verify `Permit2` (`0x0000...BA3`) domain separator on Sepolia and verify exact-output `BalanceDelta` sign conventions (`delta.amount0()` / `delta.amount1()`) with real liquidity on a Sepolia fork before broadcasting!


---

<!-- BEGIN 03-72h-plan.md -->

# VouchHook.eth — 72-Hour Execution Plan (`Thu 22:30` → `Sun 22:30 IST`)

**Hard Mandate:** Owner has ETH staked on ETHGlobal Agentic Markets — **a valid, live, qualifying submission before Sun `2026-12-06 22:30 IST` is NON-NEGOTIABLE.**  
**Model Split:** **Claude Opus 5.5 is available for the ENTIRE 72-hour build** (owner applies a Claude usage reset right before kickoff). **Claude Opus 5.5** owns **all smart contracts, ENSv2 wiring, Foundry unit/fuzz/invariant/fork tests, Permit2/relayer integration, `Uniswap/uniswap-ai` PR, and forensic `FEEDBACK.md` throughout the full 72 hours**; **Gemini Hydrogen** lanes own the **Next.js frontend, UI polish, live Inspector views, static corpus visualizations, and demo-prep tooling** from Friday onward.

---

## 1. Lane Architecture (Full-72h Claude Opus 5.5 + Gemini Hydrogen Split)

| Lane | Model | Window | Owned Scope | Hard Boundary |
|---|---|---|---|---|
| **Lane C1 — Core Contracts & Security Tests** | **Claude Opus 5.5** | **Thu 22:30 → Sun 02:00** *(full build)* | `ENSv2ReaderLib`, `ENSIP31ParserLib`, `VouchHook`, `VouchSettlement`, `AddrTimelockGuard`, `VouchVenueToken` (`IVenuePolicy`), `MockAgentRegistry`, Foundry unit + fuzz + invariant + Sepolia fork tests, Sepolia deploy, gas benchmarks, and forensic `FEEDBACK.md`. | Owns all Solidity & on-chain correctness across the entire 72 hours. |
| **Lane C2 — ENSv2 Wiring & Hardest Integrations** | **Claude Opus 5.5** | **Thu 22:30 → Sun 02:00** *(full build)* | Register `<fleet>.eth`, deploy `UserRegistry`, `SellerResolver`, `OpsResolver`, mint 3 subnames (`seller`, `pricing`, `sentinel`), wire `grantSetterRoles` EAC grants, write ENSIP-25/26/28/31 + `vouch-status`, wire `AddrTimelockGuard`, build Permit2 EIP-712 witness signer + relayer tx endpoints + `/api/mcp` + `pnpm verify <tx>` + `Uniswap/uniswap-ai` PR + URC-5 Last Call post. | Owns all cryptographic signing, ABI vendoring (`packages/abis/`), ENSv2 mutations, and hardest backend/protocol integrations. |
| **Lane G1 — Judge-First Web Frontend** | **Gemini Hydrogen** | **Fri 09:00 → Sun 02:00** | Next.js + Tailwind + viem live ENSv2 Fleet Inspector (`seller`, `pricing`, `sentinel` read dynamically from Sepolia, zero hardcoded values), 4-button zero-wallet Judge Sandbox consuming Lane C2's relayer API, ERC-7751 decoded revert banners, honesty badges (`LIVE / SEPOLIA`, `URC-5 TEST TOKEN`, `60s DEMO TIMELOCK`), Vercel deploy. | Strictly consumes `packages/abis/`, `deployments/sepolia.json`, and Lane C2's typed API routes. |
| **Lane G2 — Demo Polish, Docs & Soak QA** | **Gemini Hydrogen** | **Fri 14:00 → Sun 16:00** | OneSource 41-pool URC-5 context panel (cited), Playwright/incognito live-URL soak tests, README formatting/diagrams, demo rehearsal checklist, subtitle/chapter-card prep. | Zero contract or signing-logic edits. |
| **Lane H — Human Owner** | **Owner** | Key checkpoints + Sun | Applies Claude reset pre-kickoff, reviews architecture, makes own git commits (ETHGlobal AI-rule compliance), attends Fri `20:30` ENS workshop / `22:30` feedback session (optional), narrates & records `2:40` human-voice video by **Sun 18:00 IST**, submits Uniswap Feedback Form & ETHGlobal Hacker Dashboard by **Sun 20:30 IST**. | Required for human-contribution & no-TTS rules. |

---

## 2. Hour-by-Hour Schedule (All Times IST)

| Window (IST) | Hours | Active Lanes | Concrete Deliverables | Go / No-Go Gate |
|---|---|---|---|---|
| **Thu 22:30–23:30** | **H0–H1** | Owner + C1 + C2 | Watch kickoff; create public GitHub repo; Commit #1 = scrubbed `docs/PLAN-pre-kickoff.md` (no local paths or internal IDs!) + `AI_USAGE.md`. Create 5 fresh Sepolia wallets (`deployer/owner`, `buyer`, `seller`, `pricing`, `sentinel`); fund `deployer` from Google Cloud + PoW + ETHGlobal Discord faucets (`>=0.15` Sepolia ETH) and fan out gas to the other 4 wallets. Clone `v4-template` `lib/` tree intact, set `auto_detect_solc = true` + `evm_version = "cancun"`, vendor exact ABIs into `packages/abis/`. | **G0 (Thu 23:30):** Repo live, all 5 wallets funded + `MockUSDC` minted + buyer one-time `ERC20.approve(PERMIT2, max)`, `forge test` green on `v4-template`. |
| **Thu 23:30–Fri 02:30** | **H1–H4** | **C1 + C2 (Opus)** | **C1:** Commit per contract/test (no 500-LOC dumps!): `ENSv2ReaderLib`, `ENSIP31ParserLib` (3 spec vectors + fuzz), `VouchHook` (`BEFORE_SWAP_FLAG = 0x0080`, allowing `settlement` + `V4Quoter`), `VouchSettlement` (CEI + `_enforceUrc5` FIRST via `ERC165Checker` + `sync`→`transfer`→`settle`→`take(actualOut)` + `tokenOut`/`poolId` in witness), `AddrTimelockGuard`, `VouchVenueToken`, `ERC8004IdentityRegistry`. Run BOTH local `Deployers`-based hook unit tests AND self-contained Sepolia fork test (`commit` → `vm.warp(+65)` → `register` → `deployProxy` → `grantSetterRoles` + `hasRoles` negative assertions → `payByName` + `forge test --gas-report`, zero C2 block!). **C2:** Deploy proxies FIRST (`UserRegistry`, `SellerResolver`, `OpsResolver`), `MockUSDC.approve(ETHRegistrar)`, THEN `makeCommitment` → `commit` → `register` `<fleet>.eth`. | **G1 (Fri 02:30 — HARD GO/NO-GO):** Local `Deployers` unit tests AND self-contained Sepolia fork test pass `payByName` → `VouchHook.beforeSwap`, all 4 custom revert selectors decoded cleanly, and `forge test --gas-report` reproduces ~74k ENSv2 read gas inside the repo! |
| **Fri 02:30–06:30** | **H4–H8** | **C1 + C2 (Opus)** | **C1:** Pre-compute `VouchSettlement` address via `vm.computeCreateAddress(deployer, nonce + 1)`, mine CREATE2 salt (`& 0x3FFF == 0x0080`), deploy `VouchHook`, `VouchSettlement`, `AddrTimelockGuard`, `ERC8004IdentityRegistry` (bidirectional `agentURI` → `seller.<fleet>.eth`), `VouchVenueToken`; sort `currency0 < currency1`, init **3 pools** (Canonical `VouchHook`, Unauthorized Hooked Copycat, Unauthorized Hookless Copycat) + seed liquidity via `PoolModifyLiquidityTest`. **C2:** Mint 3 subnames (`seller`, `pricing`, `sentinel`), set ENSIP-25/26/28/31 + `vouch-status`, grant EAC via `grantSetterRoles`, transfer `ROLE_SET_ADDRESS` + `ROLE_SET_ADDRESS_ADMIN` + `ROLE_UPGRADE` to `AddrTimelockGuard` & revoke owner direct `ROLE_SET_ADDRESS`. Execute mined revert-proof txs with explicit `gas: 500_000n`! | **G2 (Fri 06:30):** Live Sepolia Etherscan/Blockscout TxIDs for: (1) succeeded `payByName`, (2) mined reverted `VenueNotAllowed` on copycat pool, (3) mined reverted `PaymentPreferenceMismatch`, (4) mined reverted `InvoiceAlreadySettled`, (5) mined reverted `EACUnauthorizedAccountRoles` when `pricing` calls `setAddress`, (6) `AddrTimelockGuard` propose + `sentinel` veto! |
| **Fri 06:30–09:00** | **H8–H10.5** | **C1 + C2 (Opus)** | Write Foundry fuzz + invariant test suite (`>=30` tests passing), capture repo-local `forge test --gas-report` for `FEEDBACK.md`, export `deployments/sepolia.json` + typed `packages/abis/` + `docs/GEMINI-HANDOFF.md` + pre-executed fallback TxID JSON for UI safety net. **Morning Owner Review at 09:00 IST.** | **G3 (Fri 09:00 — CORE ON-CHAIN GREEN):** All Solidity deployed, verified, tested, and proven with real Sepolia TxIDs; Opus continues owning backend/agents/PR/tests. |
| **Fri 09:00–18:00** | **H10.5–H19.5** | **C2 (Opus) + G1/G2 (Gemini)** | **C2 (Opus):** Build TypeScript `vouch-sdk` (random-nonce Permit2 witness EIP-712 signer, ENSIP-31 binary codec, URC-5 pre-checker, ERC-7751 revert decoder, explicit `universalResolverAddress: 0xeEeE...EeEe`), **real LLM/MCP Buyer Agent loop**, live `/api/mcp` ENSIP-26 server, **autonomous `sentinel` watcher** (auto-vetoes unknown `AddrRotationProposed` targets!), and async-polling relayer routes (return txHash immediately for Vercel 10s limit; separate key per action; KV/cap rate limit; explicit `gas: 500_000n` on revert buttons). **G1/G2 (Gemini):** Build Next.js live ENSv2 Fleet Inspector (zero hardcoded values + **free-text arbitrary ENS lookup box** + **client-side ENSIP-28 `verifyTypedData`** + **`addr(pricing) == hasRoles` proof**) + 4-button Judge Sandbox UI + pre-executed fallback TxID panel. | **G4 (Fri 18:00):** Local web app + real Buyer Agent loop + autonomous Sentinel watcher execute all 4 beats live on Sepolia with zero MetaMask popups and zero state corruption across repeated runs. |
| **Fri 18:00–Sat 01:00** | **H19.5–H26.5** | **C1/C2 (Opus) + G1 (Gemini) + Owner** | Deploy web app + relayer to Vercel production URL; smoke-test in incognito. **C1/C2 (Opus):** Ship `pnpm verify <tx>` and `pnpm resolve <name>` CLIs. Owner optionally shows live Beat 2 + Beat 3 at ETHGlobal Feedback Session (`Fri 22:30 IST`) and checks ENS workshop (`Fri 20:30 IST`) for any Sepolia ERC-8004 registry or reverse-name support. | **G5 (Sat 01:00):** Live public URL works end-to-end in incognito on Sepolia (including arbitrary ENS lookup!). |
| **Sat 09:00–12:00** | **H34.5–H37.5** | **C1/C2 (Opus) + G1/G2 (Gemini)** | **SATURDAY NOON CUT LINE (`Sat 12:00 IST`).** Polish UI honesty badges, verify all 4 beats replay reliably 3× in a row without RPC hiccups, run Playwright incognito soak test. **C1/C2 (Opus):** If core is 100% green, optionally add 4th transient subname prune/respawn beat on Sepolia `UserRegistry`. | **G6 (Sat 12:00 — HARD CUT LINE):** Everything not green at Sat 12:00 IST is cut per §3 below. |
| **Sat 12:00–20:00** | **H37.5–H45.5** | **C1/C2 (Opus) + G2 (Gemini)** | **C2 (Opus):** Open real PR to `Uniswap/uniswap-ai` (`pay-with-any-token` skill adding ENSv2 name-witness + URC-5 pre-check) + post URC-5 Last Call technical review on `gov.uniswap.org/t/26307` (before Dec 7!). **C1 (Opus):** Write forensic root `FEEDBACK.md` (exact hex selectors, gas tables, `BaseHook` migration, ENSv2 `grantRoles` trap). **G2 (Gemini):** UI polish & visual QA. | **G7 (Sat 20:00):** PR live, `FEEDBACK.md` complete, UI feature-frozen. |
| **Sat 20:00–Sun 02:00** | **H45.5–H51.5** | **C1/C2 (Opus) + G2 (Gemini)** | Finalize Judge-First `README.md` with line-10 verification table, exact `file.sol#Lxx-Lyy` links, every succeeded & reverted Sepolia TxID, `AI_USAGE.md` full attribution log. Run final `forge test`, `pnpm test`, and incognito live-URL soak test. | **G8 (Sun 02:00 — CODE FREEZE):** Zero contract or app logic changes after Sun 02:00 IST. |
| **Sun 09:00–18:00** | **H58.5–H67.5** | **Owner + G2** | Two full rehearsals of the 4 demo beats; record `2:40` human-voice `>=720p` video (burned-in subtitles, upper-left chapter cards, zero TTS, zero speed-up); upload video and embed link in `README.md`. Refill relayer wallet if needed (`>=0.05` Sepolia ETH buffer for 120h judging). | **G9 (Sun 18:00 — 4.5h BEFORE DEADLINE):** Final video uploaded & verified playing cleanly! *(Hard minimum: 18:30 IST = 4h before deadline.)* |
| **Sun 18:00–20:30** | **H67.5–H70** | **Owner** | Submit **[Uniswap Developer Feedback Form](https://developers.uniswap.org/hackathon-feedback)** linking `FEEDBACK.md`. Fill ETHGlobal Hacker Dashboard (title, description, public GitHub URL, live Vercel URL, video link, select **ENS** and **Uniswap Foundation** prizes, paste crisp integration & feedback summaries). **Submit by Sun `20:30 IST` (2 full hours before the `22:30 IST` hard stop!)** | **G10 (Sun 20:30):** Valid submission confirmed on Hacker Dashboard; owner's ETH stake 100% protected! |

---

## 3. Ordered Cut List (Stake-Protection Discipline)

If any gate slips, **cut strictly from top to bottom** — NEVER risk missing a valid on-time submission:

1. **Cut #1 (Stretch):** 4th transient subname prune/respawn beat (keep `sentinel` veto + `vouch-status` pause on the 3-name core).
2. **Cut #2 (Optional Giveback):** `gov.uniswap.org/t/26307` forum post and `Uniswap/uniswap-ai` live PR (keep the patch in `docs/uniswap-ai-pr-patch.md` + `FEEDBACK.md`).
3. **Cut #3 (Secondary Fixture):** CC0 `VGT` URC-5 deployment if `0.8.30` compilation conflicts with `0.8.28` → deploy a minimal 40-line `MockVenueToken` implementing `IVenuePolicy` directly (`venueEnforcement() = Enforced`, `venueAllowed()`), openly labeled as a URC-5 test token.
4. **Cut #4 (Secondary Standard):** `MockAgentRegistry` / live `ENSIP-25` lookup (keep `ENSIP-26` + `ENSIP-28` + `ENSIP-31` live on Sepolia).
5. **Cut #5 (Governance Complexity):** If `AddrTimelockGuard` slips past Fri 06:00, implement the timelock as a 45-line minimal contract (`propose`/`veto`/`execute` for a single hardcoded `SellerResolver` + `coinType=60`).
6. **NEVER CUT (Hard Disqualification / Core Identity):**
   - Public GitHub repo with multi-day commit history + `AI_USAGE.md` + committed pre-kickoff spec
   - Live Sepolia ENSv2 names (`seller`, `pricing`, `sentinel.<fleet>.eth`) resolving via `UniversalResolverProxy` with zero hardcoded values + at least 1 delegated EAC role (`pricing` → `payment-preference`)
   - Live Sepolia `VouchHook` (`beforeSwap` reading ENSv2 `addr` + `ENSIP-31` live) + `VouchSettlement.payByName` (Permit2 witness + URC-5 check) with real succeeded & reverted Sepolia TxIDs
   - Working live Vercel URL (ENS disqualifies video-only!)
   - Root `FEEDBACK.md` + submitted Uniswap Developer Feedback Form + `README.md` line pointers
   - `2:40` human-voiced `>=720p` demo video recorded by Sun `18:00 IST` and submitted by Sun `20:30 IST`


---

<!-- BEGIN 04-risk-register.md -->

# VouchHook.eth — Risk Register & Concrete Mitigations

Every risk below is tailored to a **72-hour Classic build**, **Claude Opus 5.5 throughout all 72h for contracts/ENSv2/tests/hard integrations + Gemini Hydrogen for frontend/demo**, **`$0` spending / `$0` mainnet funds**, and **mandatory valid submission to protect the owner's ETHGlobal stake**.

| # | Risk Category | Specific Failure Mode | Likelihood / Impact | Concrete Mitigation & Contingency |
|---|---|---|---|---|
| **R1** | **Post-Cutoff ABIs (Opus + Gemini)** | ENSv2 Sepolia (`contracts-v2@07e55a05`), `@openzeppelin/uniswap-hooks`, `v4-core`, and `URC-5` (`IVenuePolicy` / `VenueGatedToken`) are post-cutoff; models hallucinate `grantRoles()` (reverts!), `BaseHook` in `v4-periphery` (404!), `bytes32 node` instead of DNS-encoded `bytes name`, direct `addr()` calls on `PermissionedResolver` (empty bytes!), or pairing `VenueGatedToken` directly with `VouchHook` (`NotCanonicalHook`!). | **Medium / Fatal** | (1) Claude Opus 5.5 owns 100% of Solidity, ENSv2 wiring, Permit2 signing, and tests across all 72h. (2) At H+0.5, vendor exact ABI JSONs + interface files into `packages/abis/` and `contracts/src/interfaces/` and commit `docs/GEMINI-HANDOFF.md` listing all verified gotchas from `02-reference-pack.md`. (3) TypeScript strict mode (`tsc --noEmit`) + Foundry fork tests gate every lane merge. |
| **R2** | **Sepolia Funding (`$0` Spend, Free Faucets Only)** | Running out of Sepolia ETH across 5 wallets (`deployer/owner`, `buyer`, `seller`, `pricing`, `sentinel`) + contract deploys + pool seeding + 120h judge relayer replays without spending real money or holding mainnet ETH (many faucets like Alchemy/Infura require `>=0.001` mainnet ETH!). | **High / High** | **Gas budget:** ENSv2 setup + 6 deploys + 3 pools + tests + 40 judge replays ≈ **`0.06–0.12` Sepolia ETH** total. **Faucet fan-out (Opus #19):** Fund **ONE** deployer wallet on Thu `22:30` from all 3 zero-mainnet-ETH faucets — (1) [Google Cloud Web3 Sepolia Faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia) (`0.05` ETH/day), (2) [Sepolia PoW Faucet](https://sepolia-faucet.pk910.de/) (`0.05–0.15` ETH in 15–30 min), (3) **ETHGlobal Event Discord faucet** — then distribute gas to the other 4 wallets from that single deployer! Use freely mintable `MockUSDC` (`0x240b...14aa`) & `MockDAI` (`0xf6fa...572b`) for ENS fees and pool liquidity (`$0` capital). Add KV/Upstash rate limiting + max gas-price guard on relayer routes. |
| **R3** | **Public Sepolia RPC Limits & Flakiness** | Single public RPC (`ethereum-sepolia-rpc.publicnode.com`) rate-limits Foundry fork tests (`forge test --fork-url`) or causes Judge Sandbox UI reads to stall/timeout during live judging. | **Medium / High** | Configure a **3-RPC fallback chain** in `viem`'s `fallback([...])` transport: (1) `https://ethereum-sepolia-rpc.publicnode.com`, (2) `https://sepolia.drpc.org`, (3) `https://1rpc.io/sepolia` (plus free-tier Alchemy/Infura Sepolia key if already owned, `$0`). Pin `--fork-block-number` during Foundry fork tests so Foundry caches RPC responses locally on disk. Add 10-second stale-while-revalidate caching in Next.js API routes for non-mutating reads (still 100% live, zero hardcoded values!). |
| **R4** | **ENSv2 Proxy / `Grant` ABI Mismatch on Night 1** | `PermissionedResolver.initialize(Grant[],bytes[])` or `VerifiableFactory.deployProxy` reverts because `Grant` tuple field order or `ETHRegistrar` commitment timing (`MIN_COMMITMENT_AGE = 60s`) wasn't verified first. | **Medium / High** | At H+0.5, read exact `PermissionedResolverImpl.json` ABI from pinned commit `07e55a05...` and run a **15-minute Foundry Sepolia fork test** executing `commit` → `vm.warp(+65)` → `register` → `deployProxy` → `grantSetterRoles` → `setData` → `findResolver` + `resolve(multicall)` before broadcasting a single live tx! |
| **R5** | **Uniswap v4 Compiler, Exact-Out, Check Order & ERC-7751 Bugs** | (a) Pinning `solc = "0.8.28"` breaks `v4-core` `0.8.26`; (b) circular `VouchHook`↔`VouchSettlement` constructors break CREATE2 mining; (c) checking `poolKey.hooks` before `_enforceUrc5` prevents `VenueNotAllowed` from ever firing; (d) plain `MockUSDC` reverts raw `supportsInterface`; (e) missing `sync()` before ERC-20 transfer reverts `CurrencyNotSettled`; (f) partial exact-out fill over-draws `take()`. | **High / High** | (1) Use `v4-template`'s exact `lib/` + `auto_detect_solc = true` + `evm_version = "cancun"`. (2) Pre-compute `VouchSettlement` via `vm.computeCreateAddress(deployer, nonce+1)`. (3) Run `_enforceUrc5` FIRST using `ERC165Checker.supportsInterface`. (4) Sort `currency0 < currency1`, assert `actualOut == exactAmountOut`, call `sync` → `transfer` → `settle` → `take`, set `settledInvoices` before `unlock` (CEI), and allow `V4Quoter` in `beforeSwap`. (5) Decode `WrappedError(0x90bfb865)` in Foundry & TS. |
| **R6** | **Permit2 Witness, Nonce & Approval Traps** | Missing one-time buyer `ERC20.approve(PERMIT2, max)`, reused nonces (`InvalidNonce`), alphabetical struct mismatch (`InvalidSigner`), or unpinned `tokenOut`/`poolId` allowing pool substitution. | **Medium / High** | Pin `tokenOut` and `poolId` inside `VouchWitness`, approve `PERMIT2` in deploy script, generate fresh random unordered nonces in relayer, and verify identical EIP-712 digest in Foundry & `viem` at H+3. |
| **R7** | **Vercel Serverless Limits, Demo State Corruption & 120h Downtime** | Vercel Hobby times out (~10s) before ~12s Sepolia blocks confirm; concurrent judge clicks collide on one relayer nonce; in-memory rate limits reset; Beat 3 preference flip breaks Beat 2 for the next judge; un-vetoed Beat 4 rotation could hijack treasury after 60s; `viem` defaults to ENSv1 resolver; relayer ETH runs dry Mon–Wed during judging. | **High / Fatal** | (1) Relayer returns `txHash` immediately and client polls receipt; use separate keys per action + Upstash/KV rate-limit; pass explicit `gas: 500_000n` (skip simulation) on revert-proof buttons so reverted txs mine! (2) Pass `universalResolverAddress: 0xeEeE...EeEe` on EVERY `viem` ENS read. (3) Run autonomous `sentinel` watcher auto-vetoing unknown rotations + Beat 2 reads current live preference dynamically + Beat 4 points rogue target at controlled wallet. (4) Ship **pre-executed fallback TxID panel** + arbitrary ENS lookup box so live site passes ENS judging even if relayer empties; monitor wallet Mon–Wed. |
| **R8** | **ETHGlobal Classic Rules, Private-Path Leaks & Stake Loss** | Submission rejected or stake forfeited due to: pre-kickoff commits, private local paths (`<local-path-scrubbed>`) or internal IDs (`the pre-kickoff Sepolia fork read benchmark`) leaked in committed pre-kickoff spec, monolithic 500-LOC Opus dumps, TTS/>4m/<720p video, missing Feedback Form screenshot, or missing `Sun 22:30 IST` cutoff. | **Low / Fatal** | (1) Scrub all private paths & internal IDs before Commit #1 (`docs/PLAN-pre-kickoff.md` + `AI_USAGE.md`); reproduce ~74k gas locally via `forge test --gas-report`. (2) Commit granularly per contract/test with owner commits. (3) Record `2:40` human-voice `>=720p` video by **Sun 18:00 IST** (4.5h early). (4) Submit Uniswap Feedback Form (+ screenshot in `docs/uniswap-feedback-form.png`) & ETHGlobal Hacker Dashboard by **Sun 20:30 IST** (2h buffer). |


---

<!-- BEGIN 05-opus-critic-review.md -->

# VouchHook.eth review: what breaks first and what judges will flag

## 1. What breaks in the first 12 hours

**Build setup and sequencing (H0–H3)**

1. **Compiler pin conflict.** `v4-core` `PoolManager.sol` (and the test `Deployers` that use it) declare an exact `pragma 0.8.26`. If `foundry.toml` pins `0.8.28`, the local hook tests won't compile. `@openzeppelin/uniswap-hooks` also depends on whichever `v4-core` version it pinned, and `SwapParams` moved from `IPoolManager` to `PoolOperation.sol` at some point. Mixing versions gives type errors.
   **Fix:** use the `lib/` tree from `v4-template` exactly as shipped, set `auto_detect_solc = true`, and never pin solc globally.
2. **Circular constructor dependency.** `VouchHook`'s constructor needs `_settlement`, and `VouchSettlement` needs `vouchHook`. The hook address is mined over its constructor args, so either order fails.
   **Fix:** compute the settlement address in advance with `vm.computeCreateAddress(deployer, nonce+1)` before running `HookMiner.find`. Alternatively, add a one-time `setSettlement()` that only the deployer can call.
3. **Gate G1 depends on lane C2.** The fork test needs a live registered name, but C2 is still registering it during the same window.
   **Fix:** do the full registration inside the fork test (`commit` → `vm.warp(+65)` → `register` → `deployProxy`) so C1 isn't blocked.
4. **Registration order.** `makeCommitment` hashes the `subregistry` and `resolver` addresses, so deploying `UserRegistry`/`OpsResolver` afterwards invalidates the commitment. Separately, `register` pulls `MockUSDC`.
   **Fix:** deploy both proxies first, then `MockUSDC.approve(ETHRegistrar)`, then commit.

**Uniswap v4 and Permit2**

5. **`VenueNotAllowed` can never fire.** `payByName` checks `poolKey.hooks == vouchHook` before `_enforceUrc5`. A hookless copycat pool therefore reverts with `InvalidHookPool`, and gate G2's "reverted `VenueNotAllowed` TxID" can't be produced.
   **Fix:** make the copycat a second `VouchHook` pool with a different fee/`tickSpacing` (hooked but not canonical), and run `_enforceUrc5` first.
6. **`_enforceUrc5` reverts on plain tokens.** When the output is `MockUSDC` (after Beat 3's flip), a raw `supportsInterface` call reverts because `MockUSDC` doesn't implement ERC-165.
   **Fix:** use `ERC165Checker.supportsInterface`, which treats a revert as "not supported".
7. **`outputToken` is never defined in `beforeSwap`.**
   **Fix:** `Currency out = params.zeroForOne ? key.currency1 : key.currency0;`. Also sort `currency0 < currency1` when creating the `MockUSDC`/`VGT` pools, because the order sets `zeroForOne`.
8. **Settlement accounting traps:**
   - The ERC-20 transfer must happen after `poolManager.sync(currencyIn)`, otherwise you get `CurrencyNotSettled`.
   - With a `sqrtPriceLimitX96`, an exact-out swap can fill only partly. `take(p.exactAmountOut)` then over-draws.
   - **Fix:** take the actual positive delta and `require(out == exactAmountOut)`. Use `TickMath.MIN_SQRT_PRICE+1` / `MAX_SQRT_PRICE-1` as the limits. Set `settledInvoices` before `unlock` (checks-effects-interactions).
9. **No quotes possible.** `sender == settlement` blocks `V4Quoter`, so nothing can quote `maxAmountIn`.
   **Fix:** quote by `eth_call`-simulating `payByName`, or allow `V4Quoter` in the sender check.
10. **Overclaim about the lock.** `PoolManager.take()` never reads the hook's `tstore`, so the payee lock is enforced only by `VouchSettlement` code. A judge reading the code will notice.
    **Fix:** reword to "hook-attested, settlement-enforced", or move the payout into the hook (`afterSwap` + `afterSwapReturnDelta`).
11. **ENS read failures surface as garbage.** An empty `vouch-status` makes `abi.decode` revert with no reason. A `findResolver` revert ends up double-wrapped in `WrappedError`.
    **Fix:** check lengths and treat an empty record as explicit; wrap `findResolver` in `try/catch` and map failures to `NoEnsResolver`.
12. **Permit2 gaps:**
    - The buyer needs a one-time `ERC20.approve(PERMIT2)`.
    - Reusing a nonce gives `InvalidNonce`, so the relayer needs fresh random unordered nonces.
    - The witness doesn't bind `tokenOut` or `poolId`, so whoever submits can pick any VouchHook pool and burn the full `maxAmountIn`.
    - **Fix:** add `address tokenOut, bytes32 poolId` to `VouchWitness`.

**ENSv2**

13. **The timelock can be bypassed.** Revoking `ROLE_SET_ADDRESS` still leaves the owner with:
    - the admin bit `ROLE_SET_ADDRESS << 128`, so the owner can re-grant itself;
    - `ROLE_UPGRADE` on the resolver proxy;
    - `ROLE_SET_RESOLVER` on `UserRegistry`, so the owner can repoint `seller` to a new resolver.

    **Fix:** move these admin bits and upgrade rights to `AddrTimelockGuard`, or document the remaining owner trust honestly.
14. **Unverified `grantSetterRoles` details.** It's not confirmed what the empty name `""` means in `grantSetterRoles(abi.encodeCall(setData, ("", key, "")))`, or whether the caller needs the admin bit.
    **Fix:** in the fork test, assert with `hasRoles` that `pricingEOA` cannot call `setData("vouch-status")` or `setAddress`.
15. **viem resolves through the wrong resolver.** `getEnsAddress` defaults to the v1 Universal Resolver.
    **Fix:** pass `universalResolverAddress: 0xeEeE…EeEe` on every read.

**Ops**

16. **"Real reverted TxIDs" never get mined.** viem's `simulate`/`estimateGas` throws before sending.
    **Fix:** send with an explicit `gas: 500_000n` and skip simulation for the revert-proof buttons.
17. **Vercel limits:**
    - Hobby functions time out (around 10s) before a ~12s Sepolia block confirms.
    - Concurrent clicks collide on the same relayer nonce.
    - An in-memory per-IP rate limit doesn't hold across serverless instances.

    **Fix:** return the tx hash at once and poll from the client; use one key per action; keep rate-limit state in Upstash/KV.
18. **Demo state gets corrupted.** If a veto fails, anyone can call `executeAddrRotation` after 60s and rotate the treasury. Beat 3 also leaves the preference flipped, so the next judge's Beat 2 fails.
    **Fix:** run an auto-veto sentinel keeper, point the rogue `newAddr` at an address you own, and have every beat read the current preference or restore it.
19. **Faucet friction.**
    **Fix:** fund one deployer from the PoW faucet and the ETHGlobal faucet, then send gas to the other four wallets from it.

## 2. What is missing for the judges

**ENS ("AI Agents with ENSv2")**

- **There is no actual AI agent.** The "Buyer Agent" is a relayer button.
  **Fix:** build a real LLM/MCP buyer loop: resolve `agent-endpoint[mcp]` → call `/api/mcp` for a quote/invoice → sign the witness → pay. Make `sentinel` an autonomous watcher that auto-vetoes rotations to unknown addresses (this also fixes item 18).
- **The delegation goes to an EOA, not a name.**
  **Fix:** have the Inspector show that `addr(pricing.<fleet>.eth)` equals the account holding the role in `SellerResolver.hasRoles`.
- **The ENSIP-25 mock is weak and only one-directional.**
  **Fix:** deploy the open-source ERC-8004 IdentityRegistry reference code on Sepolia, with its `agentURI` pointing back to `seller.<fleet>.eth`.
- **ENSIP-28 consent is displayed but never checked.**
  **Fix:** verify the signature in the UI against the `Consent` typehash.
- **The ENS app may not display v2 names.**
  **Fix:** ship `pnpm resolve <name>` calling the Universal Resolver directly, plus an input box that resolves any name, so the "no hard-coded values" claim is provable.
- **Missing extra:** set primary names (reverse records) for the agent EOAs if Sepolia ENSv2 supports it.

**Uniswap Foundation**

- **"Why is this a hook?"** `VouchSettlement` could do the ENS check alone, and `sender == settlement` makes the pool private and unusable with Universal Router.
  **Fix:** explain that the hook guarantees LPs every swap is a verified name-bound payment. Optionally reward that with a dynamic-fee discount (`fee | OVERRIDE_FEE_FLAG`).
- **The `uniswap-ai` PR risks looking like self-promotion.**
  **Fix:** make it generic (an ENS name-resolution step and a URC-5 `venueAllowed` pre-check) with no dependency on `VouchHook`.
- **The 74.1k gas figure comes from the private the pre-kickoff Sepolia fork read benchmark doc.**
  **Fix:** reproduce it with `forge test --gas-report` in the repo and cite that.
- **Missing proof:** local `Deployers`-based hook unit tests (not only fork tests), and a screenshot of the submitted feedback form in `docs/`.

**ETHGlobal Classic rules and credibility**

- **The pre-kickoff kit leaks private paths.** It contains `<local-path-scrubbed>` links and private the pre-kickoff Sepolia fork read benchmark citations.
  **Fix:** scrub them, label the file "planning only", and inline the relevant excerpts.
- **Opus will write ~500 LOC in a few big chunks.**
  **Fix:** commit per contract or test, and log prompts in `AI_USAGE.md`.
- **Overclaims will cost credibility with Solidity judges:** "sole holder of `ROLE_SET_ADDRESS`", "non-bypassable", and the unsourced ERC-8478 "5,570/5,575" stat.
  **Fix:** correct the first two and cite or cut the stat.
- **Missing safety net:** a fallback panel of TxIDs that were executed in advance, so the live URL still works if the relayer runs out of ETH during the 120h judging window. Re-check it Monday–Wednesday.
