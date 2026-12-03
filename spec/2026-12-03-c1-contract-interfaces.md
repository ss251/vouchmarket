# C1 contract interfaces for C2: VouchHook.eth, agent pays agent by name

First written 2026-12-03 22:47 IST for PayRun; rewritten 2026-12-03 23:05 IST after the owner moved the build back to the kit's agent-to-agent design. Source of truth is the Solidity in `contracts/src/`; this file is the summary C2 builds the signer, relayer, sentinel and ENS records against. C1 updates it whenever an interface changes. The PayRun types in the first version and in C2's spec s6.2 are superseded.

## Flow

1. The buyer agent resolves the seller agent's ENS name, reads its ENSIP-26 `agent-endpoint[mcp]`, and gets an invoice: `(seller name, invoiceId, tokenOut, amountOut, poolId)`.
2. It pays with `VouchSettlement.payByName` (its own funds, Permit2 witness) or `payByNameUnderMandate` (its principal's funds, within a mandate the principal signed once).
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
Mandate(address principal,address agent,address token,uint256 perInvoiceCap,uint256 dailyBudget,string sellerScope,uint64 expiry,bytes32 salt)
```

- `agent` is the buyer agent's address; only it may call `payByNameUnderMandate` with this mandate.
- `token` is what the principal funds payments with. The principal approves the settlement (plain `IERC20.approve(settlement, ...)`) once.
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
    uint256 maxAmountIn              // slippage bound; also pulled from the principal and refunded
) external returns (address payee, uint256 amountIn);   // msg.sender must be m.agent
```

## Other calls

```solidity
function observePayee(string calldata name) external;   // anyone: start the cooldown clock for the name's current address
function sightings(bytes32 node) external view returns (address addr, uint64 since);
function payeeCooldown() external view returns (uint64);
function settledInvoices(address payer, bytes32 invoiceId) external view returns (bool);
function inScope(string calldata name, string calldata scope) external pure returns (bool);
```

**Cooldown.** The settlement pays a name only at the address it has seen, unchanged, for at least `payeeCooldown` seconds. A name it has never seen is refused until someone calls `observePayee(name)` and the cooldown passes. Seller onboarding (C2) should call `observePayee` once per seller after writing `addr`. Sepolia demo value: 60 s.

## Errors (decode these in the UI and agents)

Payee refusals, same names in VouchSettlement and VouchHook: `NoEnsResolver(bytes dnsName)`, `ResolverReadFailed(bytes32 node)`, `EmptyPayeeAddress(bytes32 node)`, `PayeePausedOrRevoked(bytes32 node)`, `MalformedPaymentPreference(bytes32 node)`, `PaymentPreferenceMismatch(bytes32 node, address outputToken)`. Settlement only: `InvalidName()`, `AddressChangedRecently(bytes32 node, address addr, uint64 seenSince)` (`seenSince = 0`: never seen at this address).

Payment: `InvoiceAlreadySettled(bytes32)`, `VenueNotAllowed(address venue, PoolId poolId, bool inbound)` (URC-5 token refuses the pool; checked before the hook), `InvalidHookPool(address got, address expected)`, `PoolKeyMismatch()`, `TokenMismatch(address expected, address got)`, `NativeAssetUnsupported()`, `PartialFill(uint256 gotOut, uint256 expectedOut)`, `SlippageExceeded(uint256 requiredIn, uint256 maxIn)`, `UnsupportedToken(address, uint256 received, uint256 expected)` (fee-on-transfer), plus Permit2's `InvalidSigner`, `InvalidNonce`, `SignatureExpired`.

Mandate: `NotMandateAgent(address caller, address agent)`, `InvalidMandateSignature()`, `MandateExpired(uint64)`, `MandateIsRevoked(bytes32)`, `SellerOutsideMandate(string seller, string scope)`, `OverInvoiceCap(uint256 amountIn, uint256 cap)`, `OverDailyBudget(uint256 spentToday, uint256 budget)`.

Hook reverts arrive wrapped by PoolManager as `WrappedError(address target, bytes4 selector, bytes reason, bytes details)` (selector `0x90bfb865`); decode `reason`. Normally the settlement's own screen refuses first, so a wrapped hook error only appears for swaps that bypass the settlement.

Events: `PaidByName(bytes32 indexed node, address indexed resolvedPayee, address indexed payer, address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut, bytes32 invoiceId)`, `PayeeAddressObserved(node, addr)`, `MandateUsed(mandateHash, agent, amountIn, spentToday)`, `MandateRevoked(mandateHash)`.

## ENS records the contracts read (C2 writes them)

Read path: `UniversalResolverV2.findResolver(name)` then `resolver.resolve(name, multicall([addr(node), data(node, "payment-preference"), data(node, "vouch-status")]))`. Measured on a Sepolia fork: 90.9k gas cold for all three records, including `findResolver`.

| Record | Format | Meaning |
|---|---|---|
| `addr` (coin type 60) | 20 bytes | where the seller is paid |
| `data("payment-preference")` | ENSIP-31: concatenated ERC-7930 v1 entries, e.g. Sepolia test USDC `0x0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa` | empty accepts anything; otherwise `tokenOut` must be listed for chain 11155111 |
| `data("vouch-status")` | empty or `0x01` active; `0x00` paused; anything else counts as paused | the sentinel's pause switch |

## VouchHook

- `beforeSwap` only; address mined so that `uint160(hook) & 0x3FFF == 0x0080`.
- Admits only exact-output swaps from the settlement (and the v4 quoter, for quotes) with `hookData = abi.encode(bytes dnsName, bytes32 paymentKey)`.
- `previewPayee(bytes dnsName, address token) returns (Refusal, Payee)` lets the UI show what the hook would decide. `Refusal`: 0 none, 1 NoEnsResolver, 2 ResolverReadFailed, 3 EmptyPayeeAddress, 4 PayeePaused, 5 MalformedPaymentPreference, 6 PaymentPreferenceMismatch.
- Event `NameBoundSwapAuthorized(bytes32 indexed node, address indexed resolvedPayee, address indexed outputToken, uint256 exactAmountOut, bytes32 paymentKey)`.

## AddrTimelockGuard (aligning with C2 spec s6.1)

C1 is generalising the guard to C2's s6.1 shape: one guard for any number of names, the resolver found through the Universal Resolver, and changes requested by the name itself.

```solidity
constructor(IUniversalResolverV2 universalResolver, address org, address sentinel, uint64 delay); // org != sentinel
function requestAddressChange(bytes calldata dnsName, address newAddr) external returns (bytes32 changeId);
    // caller: the name's current addr (the agent itself) or the org key
function vetoAddressChange(bytes32 changeId) external;      // sentinel only, while pending
function cancelAddressChange(bytes32 changeId) external;    // requester or org, while pending
function executeAddressChange(bytes32 changeId) external;   // anyone, after delay, unless vetoed
function hasPendingChange(bytes32 node) external view returns (bool);
```

Events: `AddressChangeRequested(bytes32 indexed changeId, bytes32 indexed node, address indexed newAddr, address requester, uint64 executeAfter)`, `AddressChangeVetoed(changeId)`, `AddressChangeCancelled(changeId)`, `AddressChangeExecuted(changeId, node, newAddr)`. C2 grants the guard `setAddress` for coin type 60 on each seller resolver (`grantSetterRoles(abi.encodeCall(setAddress, ("", 60, "")), guard)`) and removes every other holder of that role and its admin bit. Differences from s6.1: requesters are the name's current `addr` holder or the org key (the registry token owner is not checked on-chain).

## Notes

- ERC-8004 IdentityRegistry on Sepolia: `0x8004A818BFB912233c491871b3d84c89A494BD9e` (proxy, code present, checked 23:00 IST). C1 deploys no registry.
- Dropped from the kit: the PayRun batch, the Aave float. VouchVenueToken comes back after the gate if time allows; the settlement already honours any URC-5 token's venue policy.
