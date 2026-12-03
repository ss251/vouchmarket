# C1 contract interfaces for C2 (PayRun on the VouchHook core)

Written 2026-12-03 23:10 IST by lane C1. Source of truth is the Solidity in `contracts/src/`; this file is the summary C2 builds the signer, relayer and ENS records against. C1 changes this file whenever an interface changes.

## Flow

1. **Draft.** The drafting agent calls `PayRunSettlement.draftRun(run)` from the address its own ENS name (`run.drafter`) resolves to. Drafting moves no money. It records `runHash` and starts the address cooldown clock for each payee.
2. **Approve.** The approver signs one Permit2 `PermitWitnessTransferFrom` whose witness is `runHash` (the EIP-712 struct hash of the run). `spender` is the settlement contract. `permitted.token` is the treasury token; `permitted.amount` is the most the run may spend (the payouts plus the swap budget).
3. **Execute.** Anyone (the relayer) calls `executeRun(run, poolKeys, permit, approver, signature)`. Each payment is resolved live; refused payments are logged and skipped; unspent budget returns to the approver in the same transaction.

The approver needs a one-time `IERC20(treasuryToken).approve(PERMIT2, type(uint256).max)`.

## EIP-712 types (witness)

```
Payment(string payee,address tokenOut,uint256 amountOut,bytes32 poolId)
PayRun(string drafter,bytes32 salt,Payment[] payments)
```

- `payee` and `drafter` are dotted ENS names as strings (`"alice.payrun.eth"`), never addresses. The contract DNS-encodes them itself. Pass names already normalized (lowercase).
- `poolId` is `bytes32(0)` for a direct payment (payee is paid in the treasury token) or the v4 `PoolId` of the VouchHook pool to swap through.
- `runHash = hashStruct(PayRun)`. The contract exposes `hashRun(run)`; check the viem digest against it.

Permit2 `witnessTypeString` (exactly, also readable as `WITNESS_TYPE_STRING()`):

```
PayRun witness)PayRun(string drafter,bytes32 salt,Payment[] payments)Payment(string payee,address tokenOut,uint256 amountOut,bytes32 poolId)TokenPermissions(address token,uint256 amount)
```

In viem `signTypedData`, use Permit2's domain (`name: "Permit2"`, `chainId: 11155111`, `verifyingContract: 0x000000000022D473030F116dDEE9F6B43aC78BA3`), primary type `PermitWitnessTransferFrom` with fields `permitted (TokenPermissions), spender (address), nonce (uint256), deadline (uint256), witness (PayRun)`. Use a fresh random nonce per run.

## Calls

```solidity
function draftRun(PayRun calldata run) external returns (bytes32 runHash);
function executeRun(
    PayRun calldata run,
    PoolKey[] calldata poolKeys,          // one per payment; zero PoolKey for direct payments
    ISignatureTransfer.PermitTransferFrom calldata permit,
    address approver,
    bytes calldata signature
) external returns (uint256 spent, uint256 paid);
function observePayee(string calldata name) external;   // anyone: start the cooldown clock now
function hashRun(PayRun calldata run) external pure returns (bytes32);
function drafts(bytes32 runHash) external view returns (address drafter, uint64 draftedAt, bool executed);
function sightings(bytes32 node) external view returns (address addr, uint64 since);
function payeeCooldown() external view returns (uint64);
```

Limits: 1 to 32 payments per run. ERC-20 only (no native ETH payouts). Fee-on-transfer treasury tokens are rejected.

## Refusals (per payment, the run continues)

`event PaymentRefused(bytes32 indexed runHash, bytes32 indexed node, uint256 index, Refusal reason)`

| code | Refusal | Meaning |
|---|---|---|
| 1 | NoEnsResolver | name has no resolver (unregistered, expired, unwired) |
| 2 | ResolverReadFailed | resolver reverted, used CCIP-Read, or answered in an unexpected shape |
| 3 | EmptyPayeeAddress | no ETH address (coin type 60) |
| 4 | PayeePaused | `vouch-status` pauses the name |
| 5 | MalformedPaymentPreference | `payment-preference` cannot be parsed |
| 6 | PaymentPreferenceMismatch | `payment-preference` is set and does not list `tokenOut` on Sepolia |
| 7 | InvalidName | the name string cannot be DNS-encoded (empty label) |
| 8 | AddressChangedRecently | the address is not the one the contract last saw, or it was first seen less than `payeeCooldown` ago |
| 9 | TransferFailed | the payee could not receive the token; a swap's output goes back to the approver |

Other events: `RunDrafted(runHash, drafterNode, drafter, payments)`, `PayeeAddressObserved(node, addr)`, `PaidByName(runHash, node, payee, index, tokenOut, amountOut, amountIn)`, `RunExecuted(runHash, approver, token, spent, paid, refused)`.

Whole-call reverts (nothing moves): `RunNotDrafted`, `RunAlreadyExecuted`, `DrafterNotAuthorized`, `PoolKeysLength`, `PoolKeyMismatch`, `VenueNotAllowed` (URC-5 token refuses the pool), `InvalidHookPool`, `TokenMismatch`, `NativeAssetUnsupported`, `PartialFill`, `SlippageExceeded` (budget too small), `UnsupportedToken`, plus Permit2's own errors (`InvalidSigner`, `InvalidNonce`, `SignatureExpired`).

## Cooldown

The settlement remembers, per ENS node, the address it last saw and since when. A payment is refused (code 8) unless the name's current address equals that address and has been seen for at least `payeeCooldown` seconds. Seeing a new address resets the clock. `draftRun` and `observePayee` record sightings, so a payee drafted at time T can be paid from `T + payeeCooldown`. Sepolia demo value: 60 s (C1 deploy default; tell C1 if the demo needs another value).

## ENS records the contracts read (C2 writes them)

All reads go `UniversalResolverV2.findResolver(name)` then `resolver.resolve(name, multicall([addr(node), data(node, "payment-preference"), data(node, "vouch-status")]))`.

| Record | Format | Meaning |
|---|---|---|
| `addr` (coin type 60) | 20 bytes | where the payee is paid |
| `data("payment-preference")` | ENSIP-31: concatenated ERC-7930 v1 entries, e.g. Sepolia test USDC `0x0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa` | empty = accept anything; otherwise `tokenOut` must be listed for chain 11155111 |
| `data("vouch-status")` | empty or `0x01` = active; `0x00` = paused; anything else is treated as paused | pause switch for the sentinel |

The drafter's own name needs an `addr` equal to the drafting agent's address and must not be paused.

## VouchHook (the payout guard)

- `beforeSwap` only. Address mined so that `uint160(hook) & 0x3FFF == 0x0080`.
- Admits swaps only from the settlement (and the v4 quoter, for quotes), only exact-output, with `hookData = abi.encode(bytes dnsName, bytes32 paymentKey)`.
- Re-resolves the payee and reverts with `NoEnsResolver`, `ResolverReadFailed`, `EmptyPayeeAddress`, `PayeePausedOrRevoked`, `MalformedPaymentPreference`, `PaymentPreferenceMismatch`, `UnauthorizedSettlement` or `ExactOutputRequired`. PoolManager wraps hook reverts in `WrappedError(address target, bytes4 selector, bytes reason, bytes details)` (selector `0x90bfb865`); decode `reason` for the inner error.
- `previewPayee(bytes dnsName, address token)` is a view the UI can call to show what the hook would decide.
- Event `NameBoundSwapAuthorized(node, resolvedPayee, outputToken, exactAmountOut, paymentKey)`.

## AddrTimelockGuard

`constructor(IAddressSetter resolver, address owner, address sentinel, uint64 delay)`; owner and sentinel must differ.

- `proposeAddrRotation(bytes dnsName, uint256 coinType, address newAddr) returns (bytes32 rotationId)` (owner)
- `vetoRotation(bytes32)` (sentinel), `cancelRotation(bytes32)` (owner), `executeAddrRotation(bytes32)` (anyone, after `delay`)
- Events `AddrRotationProposed(rotationId, dnsName, coinType, newAddr, executeAfter)`, `AddrRotationVetoed`, `AddrRotationCancelled`, `AddrRotationExecuted`.
- C2 grants the guard `setAddress` on the payees' resolver with `grantSetterRoles(abi.encodeCall(IAddressSetter.setAddress, ("", 60, "")), guard)` and removes every other holder of ROLE_SET_ADDRESS and its admin bit. Note: PermissionedResolver setter roles are per resolver and per argument (coin type or key), not per name, so one resolver per guarded name keeps the scope tight.

## Notes for C2 from the vendor skills

- ERC-8004 registries on testnets (ethskills `standards`): IdentityRegistry `0x8004A818BFB912233c491871b3d84c89A494BD9e`, ReputationRegistry `0x8004B663056A597Dffe9eCcC1965A193B7388713`. Verify code on Sepolia before using them for ENSIP-25.
- The pre-kickoff kit's `VouchVenueToken` and buyer-agent flow are dropped. The settlement still honours any URC-5 token's venue policy.
