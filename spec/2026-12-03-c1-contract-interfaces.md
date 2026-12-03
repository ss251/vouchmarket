# C1 contract interfaces for C2: VouchHook.eth, agent pays agent by name

First written 2026-12-03 22:47 IST for PayRun; rewritten 2026-12-03 23:05 IST after the owner moved the build back to the kit's agent-to-agent design; updated 2026-12-03 23:20 IST for the Bloxchain account entry points and the audit fixes, and 23:41 IST after audit pass 2 (see `spec/audits/`). **Pass-2 changes C2 must pick up: the mandate signs `payer` again; accounts call `setAccountPrincipal` once; sellers call `enroll` on the guard once; replay is keyed by the seller's node.** Source of truth is the Solidity in `contracts/src/`; this file is the summary C2 builds the signer, relayer, sentinel and ENS records against. C1 updates it whenever an interface changes. The PayRun types in the first version and in C2's spec s6.2 are superseded.

## Flow

1. The buyer agent resolves the seller agent's ENS name, reads its ENSIP-26 `agent-endpoint[mcp]`, and gets an invoice: `(seller name, invoiceId, tokenOut, amountOut, poolId)`.
2. It pays with one of four entry points:
   - `payByName`: an EOA buyer's own funds under a Permit2 witness signature (Permit2 also accepts ERC-1271, so a contract buyer works too).
   - `payByNameUnderMandate`: the principal's funds, within a mandate the principal signed once; the caller is the mandate's agent.
   - `payByNameFromCallerUnderMandate`: the Bloxchain path (a). The BasicAccount is the mandate's `agent` and pays from its own allowance, within the human principal's per-invoice cap, daily budget, seller scope and expiry.
   - `payByNameFromCaller`: the Bloxchain path (b). The caller pays from its own allowance with no mandate limits, for payments the principal approved through the account's time-delay review; the account's policy gates it.

   Every entry point applies the same name rules: live resolution, the address cooldown and AddrTimelockGuard refusals, and the hook-gated swap.
3. The settlement resolves the seller's name live and refuses (reverts) unless the name has a resolver and an address, is not paused, accepts `tokenOut` in its ENSIP-31 record, and its address has been seen unchanged for `payeeCooldown`. It then swaps exact-output through the VouchHook pool (the hook re-resolves the name and attests the payee) and the output goes straight to that address. Unspent input is refunded in the same transaction.

## Invoice (Permit2 witness for `payByName`)

```
Invoice(string seller,bytes32 invoiceId,address tokenOut,uint256 amountOut,bytes32 poolId)
```

- `seller` is the dotted ENS name (`"seller.vouch.eth"`), never an address. Pass it normalized (lowercase).
- `poolId` is the v4 `PoolId` of the VouchHook pool, or `bytes32(0)` for a direct payment when the buyer already holds `tokenOut`.
- Witness = `hashInvoice(invoice)` (EIP-712 struct hash; the contract exposes `hashInvoice`).

Permit2 `witnessTypeString` (also `WITNESS_TYPE_STRING()`):

```
Invoice witness)Invoice(string seller,bytes32 invoiceId,address tokenOut,uint256 amountOut,bytes32 poolId)TokenPermissions(address token,uint256 amount)
```

viem: domain `{ name: "Permit2", chainId: 11155111, verifyingContract: 0x000000000022D473030F116dDEE9F6B43aC78BA3 }`, primary type `PermitWitnessTransferFrom { permitted: TokenPermissions, spender: address, nonce: uint256, deadline: uint256, witness: Invoice }`. `spender` is the settlement. `permitted.amount` is the most the payment may consume (the quote plus slippage). Fresh random nonce per payment. The buyer approves Permit2 once for its input token.

```solidity
function payByName(
    Invoice calldata inv,
    PoolKey calldata poolKey,        // the pool inv.poolId names; zero key for a direct payment
    ISignatureTransfer.PermitTransferFrom calldata permit,
    address buyer,                   // Permit2 signer; any relayer may submit
    bytes calldata permitSig
) external returns (address payee, uint256 amountIn);
```

## Mandate (principal's EIP-712 signature for `payByNameUnderMandate`)

Domain: `{ name: "VouchSettlement", version: "1", chainId: 11155111, verifyingContract: <settlement> }`.

```
Mandate(address principal,address agent,address payer,address token,uint256 perInvoiceCap,uint256 dailyBudget,string sellerScope,uint64 expiry,bytes32 salt)
```

- `principal` signs the mandate. An EOA signature works; ERC-1271 contract wallets also work (OpenZeppelin `SignatureChecker`).
- `agent` is the only caller that may use it: for Bloxchain, the BasicAccount's address.
- `payer` is whose tokens pay, and it is signed so a mandate cannot switch funding source: `payer = principal` for `payByNameUnderMandate`, `payer = agent` (the account) for `payByNameFromCallerUnderMandate`. A mismatch reverts `MandatePayerMismatch`.
- On the account path, `principal` must be the principal the account registered with `setAccountPrincipal(principal)` (called from the account under its owner's authority, once). Otherwise `PrincipalNotRegistered`: without this, whoever operates the account could sign an unlimited mandate.
- `token` is what payments are funded with. Whoever pays (the principal for `payByNameUnderMandate`, the calling account for `payByNameFromCallerUnderMandate`) approves the settlement (plain `IERC20.approve(settlement, ...)`) once.
- `perInvoiceCap` and `dailyBudget` are in `token` units and apply to the amount actually spent (swap input included). The day is the UTC day (`block.timestamp / 1 days`).
- `sellerScope`: `""` allows any seller; `"vouch.eth"` allows `vouch.eth` and any name below it (label boundary enforced, so `evilvouch.eth` fails).
- The principal may sign with an EOA or a contract wallet (ERC-1271 via OpenZeppelin `SignatureChecker`).
- `revokeMandate(mandate)` (principal only) ends it for good. `hashMandate(mandate)` returns the EIP-712 digest, which is also the key for `revokedMandates` and `mandateSpent(digest, day)`.

```solidity
function payByNameUnderMandate(
    Invoice calldata inv,
    PoolKey calldata poolKey,
    Mandate calldata m,
    bytes calldata mandateSig,
    uint256 maxAmountIn              // slippage bound; pulled from m.principal, unspent part refunded
) external returns (address payee, uint256 amountIn);   // msg.sender must be m.agent

function payByNameFromCallerUnderMandate(
    Invoice calldata inv,
    PoolKey calldata poolKey,
    Mandate calldata m,
    bytes calldata mandateSig,
    uint256 maxAmountIn              // pulled from msg.sender, unspent part refunded
) external returns (address payee, uint256 amountIn);   // msg.sender must be m.agent; payer = msg.sender

function payByNameFromCaller(
    Invoice calldata inv,
    PoolKey calldata poolKey,
    address tokenIn,                 // token the caller pays with; caller approved the settlement
    uint256 maxAmountIn
) external returns (address payee, uint256 amountIn);   // payer = msg.sender, no mandate limits
```

## Other calls

```solidity
function observePayee(string calldata name) external;   // anyone: start the cooldown clock for the name's current address
function sightings(bytes32 node) external view returns (address addr, uint64 since);
function payeeCooldown() external view returns (uint64);
function setAccountPrincipal(address principal) external;   // called by an account, names its mandate principal
function accountPrincipal(address account) external view returns (address);
function settledInvoices(address payer, bytes32 sellerNode, bytes32 invoiceId) external view returns (bool);
function invoiceKey(bytes32 sellerNode, bytes32 invoiceId) external pure returns (bytes32);   // replay key per payer
function addrGuard() external view returns (address);   // the AddrTimelockGuard the settlement reads
function inScope(string calldata name, string calldata scope) external pure returns (bool);
```

**Replay.** Each payer can settle a given seller's invoice id once, keyed by the seller's resolved node; two sellers may use the same id.

**Enrolment.** When the settlement has a guard (it does on Sepolia), it pays only names enrolled in that guard (`PayeeNotEnrolled` otherwise). Seller onboarding: write `addr`, grant the guard its resolver role, then the seller's address calls `AddrTimelockGuard.enroll(dnsName)` and anyone calls `observePayee(name)`; the seller is payable `payeeCooldown` later.

**Cooldown.** The settlement pays a name only at the address it has seen, unchanged, for at least `payeeCooldown` seconds. It also refuses a name with a pending AddrTimelockGuard change, and a name whose address the guard changed less than `payeeCooldown` ago. A name it has never seen is refused until someone calls `observePayee(name)` and the cooldown passes. Seller onboarding (C2) should call `observePayee` once per seller after writing `addr`. Sepolia demo value: 60 s.

## Errors (decode these in the UI and agents)

Payee refusals, same names in VouchSettlement and VouchHook: `NoEnsResolver(bytes dnsName)`, `ResolverReadFailed(bytes32 node)`, `EmptyPayeeAddress(bytes32 node)`, `PayeePausedOrRevoked(bytes32 node)`, `MalformedPaymentPreference(bytes32 node)`, `PaymentPreferenceMismatch(bytes32 node, address outputToken)`. Settlement only: `InvalidName()`, `AddressChangedRecently(bytes32 node, address addr, uint64 seenSince)` (`seenSince = 0`: never seen at this address; otherwise the sighting time or the guard's change time), `AddressChangePending(bytes32 node)`, `PayeeNotEnrolled(bytes32 node)`, `ZeroAmount()`, `AmountTooLarge(uint256)`.

Payment: `InvoiceAlreadySettled(bytes32)`, `VenueNotAllowed(address venue, PoolId poolId, bool inbound)` (URC-5 token refuses the pool; checked before the hook), `InvalidHookPool(address got, address expected)`, `PoolKeyMismatch()`, `TokenMismatch(address expected, address got)`, `NativeAssetUnsupported()`, `PartialFill(uint256 gotOut, uint256 expectedOut)`, `SlippageExceeded(uint256 requiredIn, uint256 maxIn)`, `UnsupportedToken(address, uint256 received, uint256 expected)` (fee-on-transfer), plus Permit2's `InvalidSigner`, `InvalidNonce`, `SignatureExpired`.

Mandate: `NotMandateAgent(address caller, address agent)`, `MandatePayerMismatch(address payer, address expected)`, `PrincipalNotRegistered(address account, address principal)`, `InvalidMandateSignature()`, `MandateExpired(uint64)`, `MandateIsRevoked(bytes32)`, `SellerOutsideMandate(string seller, string scope)`, `OverInvoiceCap(uint256 amountIn, uint256 cap)`, `OverDailyBudget(uint256 spentToday, uint256 budget)`.

Hook reverts arrive wrapped by PoolManager as `WrappedError(address target, bytes4 selector, bytes reason, bytes details)` (selector `0x90bfb865`); decode `reason`. Normally the settlement's own screen refuses first, so a wrapped hook error only appears for swaps that bypass the settlement.

Events: `PaidByName(bytes32 indexed node, address indexed resolvedPayee, address indexed payer, address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut, bytes32 invoiceId)`, `PayeeAddressObserved(node, addr)`, `MandateUsed(mandateHash, agent, amountIn, spentToday)`, `MandateRevoked(mandateHash)`.

## ENS records the contracts read (C2 writes them)

Read path: `UniversalResolverV2.findResolver(name)` then `resolver.resolve(name, multicall([addr(node), data(node, "payment-preference"), data(node, "vouch-status")]))`. Measured on a Sepolia fork: 91.7k gas cold for all three records, including `findResolver`.

| Record | Format | Meaning |
|---|---|---|
| `addr` (coin type 60) | 20 bytes | where the seller is paid |
| `data("payment-preference")` | ENSIP-31: concatenated ERC-7930 v1 entries, e.g. Sepolia test USDC `0x0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa` | empty accepts anything; otherwise `tokenOut` must be listed for chain 11155111 |
| `data("vouch-status")` | empty or `0x01` active; `0x00` paused; anything else counts as paused | the sentinel's pause switch |

## VouchHook

- `beforeInitialize` and `beforeSwap`; address mined so that `uint160(hook) & 0x3FFF == 0x2080`.
- Only `poolCreator` (the deployer) may create VouchHook pools, with a static LP fee of at most 1% (`UnauthorizedPoolCreator`, `PoolFeeTooHigh`).
- Admits only exact-output swaps from the settlement (and the v4 quoter, for quotes) with `hookData = abi.encode(bytes dnsName, bytes32 paymentKey)`.
- `previewPayee(bytes dnsName, address token) returns (Refusal, Payee)` lets the UI show what the hook would decide. `Refusal`: 0 none, 1 NoEnsResolver, 2 ResolverReadFailed, 3 EmptyPayeeAddress, 4 PayeePaused, 5 MalformedPaymentPreference, 6 PaymentPreferenceMismatch.
- Event `NameBoundSwapAuthorized(bytes32 indexed node, address indexed resolvedPayee, address indexed outputToken, uint256 exactAmountOut, bytes32 paymentKey)`.

## AddrTimelockGuard (aligning with C2 spec s6.1)

C1 is generalising the guard to C2's s6.1 shape: one guard for any number of names, the resolver found through the Universal Resolver, and changes requested by the name itself.

```solidity
constructor(IUniversalResolverV2 universalResolver, address org, address sentinel, uint64 delay); // org != sentinel, delay > 0
function enroll(bytes calldata dnsName) external returns (bytes32 node);   // by the name's current addr, once, permanent
function enrolled(bytes32 node) external view returns (bool);
function requestAddressChange(bytes calldata dnsName, address newAddr) external returns (bytes32 changeId);
    // caller: the name's current addr or the org key; enrolled names only; one pending change per name for everyone
function vetoAddressChange(bytes32 changeId) external;      // sentinel only, while pending
function cancelAddressChange(bytes32 changeId) external;    // requester or org, while pending
function executeAddressChange(bytes32 changeId) external;   // anyone, after delay, unless vetoed;
    // a change that can never apply (stale, requester no longer holds the name, name moved to another
    // resolver) is dropped instead: status Cancelled, event AddressChangeDropped(changeId, reason)
function lastExecutedAt(bytes32 node) external view returns (uint64);
function hasPendingChange(bytes32 node) external view returns (bool);
```

Events: `AddressChangeRequested(bytes32 indexed changeId, bytes32 indexed node, address indexed newAddr, address requester, uint64 executeAfter)`, `AddressChangeVetoed(changeId)`, `AddressChangeCancelled(changeId)`, `AddressChangeExecuted(changeId, node, newAddr)`. **Resolver roles (audit pass 2).** The guard only protects a name if nobody else can change what `addr(node)` returns. On each seller resolver: coin type 60 must be set (otherwise the default coin type is read); nobody may hold `ROLE_LINK`, root `ROLE_SET_ADDRESS`, a setter for the default coin type, or `ROLE_UPGRADE` (or their admin bits); and the registry must not let anyone swap the resolver without the same care. C2 grants the guard `setAddress` for coin type 60 on each seller resolver (`grantSetterRoles(abi.encodeCall(setAddress, ("", 60, "")), guard)`) and removes every other holder of that role and its admin bit. Differences from s6.1: requesters are the name's current `addr` holder or the org key (the registry token owner is not checked on-chain).

## Notes

- ERC-8004 IdentityRegistry on Sepolia: `0x8004A818BFB912233c491871b3d84c89A494BD9e` (proxy, code present, checked 23:00 IST). C1 deploys no registry.
- Dropped from the kit: the PayRun batch, the Aave float. VouchVenueToken comes back after the gate if time allows; the settlement already honours any URC-5 token's venue policy.
