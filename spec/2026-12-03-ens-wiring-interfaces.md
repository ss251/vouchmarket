# ENSv2 wiring: interfaces between the contracts lane and the ENS lane

Written Thu 3 Dec 2026, about 22:40 IST, shortly after kickoff. Owner of this file: the ENS
wiring lane (C2). Changes that touch the contracts lane (C1) are proposals until C1 confirms them
in this file.

## 1. Repository layout and ownership

| Path | Owner | Contents |
|---|---|---|
| `contracts/` | C1 | Foundry project. `contracts/lib/` holds git submodules only. |
| `packages/abis/` | C2 | ABIs as typed TypeScript (`as const`) for viem: ENSv2 Sepolia ABIs synced from the pinned `ensdomains/contracts-v2` commit, Permit2 fragments, and our own contracts' ABIs exported from `contracts/out` once C1 builds them. |
| `packages/ens/` | C2 | ENSv2 helpers (DNS encoding, namehash, ENSIP-31/ERC-7930 codec, ENSIP-28 consent, resolver reads through the Universal Resolver) and the Sepolia wiring scripts. |
| `packages/witness/` | C2 | EIP-712 Permit2 witness signer (single and batch transfers). |
| `deployments/sepolia.json` | shared | Top-level key `ens` is written by C2's scripts; top-level key `contracts` by C1's scripts. Each side rewrites only its own key. |
| `spec/` | both | Interface agreements like this file, dated. |

The JavaScript side uses bun workspaces (`packages/*`).

## 2. Pinned external addresses (Sepolia, chain 11155111)

Read live on 3 Dec 2026 at block 12,264,255; the code size of each was non-zero.

| Contract | Address |
|---|---|
| UpgradableUniversalResolverProxy | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` |
| RootRegistry | `0xb458d6a3a77919449d03e7a6903c26827c1ec43f` |
| ETHRegistry | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` |
| ETHRegistrar | `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3` (commitment age 60 s to 86,400 s) |
| VerifiableFactory | `0xda70306c98e97ece36f997a21368e53298572991` |
| UserRegistryImpl | `0x9bd8a88719068d09ecee662f36c0e3856708366a` |
| PermissionedResolverImpl | `0x115eb53f0c60696633855f90b138178fb40b2b2c` |
| ENS test USDC (6 decimals, open `mint`) | `0x240b0316df57887dbbe58b586508b19e633a14aa` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| ERC-8004 IdentityRegistry (testnets) | `0x8004A818BFB912233c491871b3d84c89A494BD9e` |

ABIs come from `ensdomains/contracts-v2` at commit `07e55a056f5b6a9c90119f501bdd05714e67dddd`,
`contracts/deployments/sepolia/`. A `.eth` name costs 8 test-USDC per year at that registrar.

## 3. What the ENSv2 permission model allows (read from source)

1. **Resolver roles are per record key, not per name.** `PermissionedResolver.setData(name, key, value)`
   checks `ROLE_SET_DATA` on `resource(key) = keccak256(key)` (or on the root resource). A role granted
   with `grantSetterRoles(abi.encodeCall(setData, ("", "payment-preference", "")), pricing)` lets
   `pricing` set `payment-preference` on **every** name that resolver serves. Any name whose records
   are delegated to an agent therefore gets its own resolver proxy.
2. `grantRoles` is disabled on the resolver; `grantSetterRoles(setter, account)` is the per-key grant,
   and `grantRootRoles` / `revokeRootRoles` still work for root-wide roles (`ROLE_SET_ADDRESS`, the
   `<< 128` admin bits, `ROLE_UPGRADE`).
3. The `.eth` owner gets `ROLE_SET_SUBREGISTRY`, `ROLE_SET_RESOLVER` (each with admin) and
   `ROLE_CAN_TRANSFER_ADMIN` on its token from the registrar. It does not get `ROLE_UNREGISTER` or
   `ROLE_UPGRADE` on the ETH registry.
4. On a `UserRegistry`, roles on a token resource can be granted only as regular roles (the registry
   shifts settable roles right by 128 for non-root resources). Root admin roles are unaffected.
5. Never call `addr(bytes32)` or `data(bytes32,string)` directly on a resolver proxy: it returns
   success with empty bytes. Read through `findResolver` and then `resolver.resolve(name, multicall)`.

## 4. Name tree for PayRun

Product decision, Thu 3 Dec 2026 about 22:40 IST: PayRun. A drafter agent proposes a payout run,
an approver signs it once over names and amounts, and the settlement contract resolves each payee
name at execution and pays in the asset the payee's ENSIP-31 record prefers.

```
<org>.eth                        ETHRegistry. Owner: organisation key. Resolver: OrgResolver.
                                 Subregistry: OrgRegistry (UserRegistry proxy).
  drafter.<org>.eth              OrgRegistry. Resolver: DrafterResolver (the agent edits its own
                                 ENSIP-26 texts there). addr = drafter key.
  approver.<org>.eth             OrgRegistry. Resolver: OrgResolver. addr = approver key.
  sentinel.<org>.eth             OrgRegistry. Resolver: OrgResolver. addr = sentinel key.
  payees.<org>.eth               OrgRegistry. Resolver: OrgResolver.
                                 Subregistry: PayeeRegistry (UserRegistry proxy).
    <payee>.payees.<org>.eth     PayeeRegistry. Owner: the payee's key. Resolver: that payee's own
                                 PayeeResolver (one PermissionedResolver proxy per payee).
```

Why one resolver per payee: section 3, item 1. A payee may edit its own `payment-preference`, and a
role on that key would otherwise cover every payee on a shared resolver. Sepolia gas makes the
extra proxies cost nothing that matters.

The wiring script reads the payee list from a config file, so adding a payee is one entry plus one
script run.

### Roles granted by the ENS lane

| Contract | Account | Roles | Why |
|---|---|---|---|
| each PayeeResolver | that payee's key | `ROLE_SET_DATA` on key `payment-preference` | Payee chooses the asset it is paid in |
| each PayeeResolver | AddrTimelockGuard | root `ROLE_SET_ADDRESS`, `ROLE_SET_ADDRESS_ADMIN`, `ROLE_UPGRADE`, `ROLE_UPGRADE_ADMIN` | The only way to change a payout address is the delayed one |
| each PayeeResolver | organisation key | the same four roles **revoked** once the guard holds them | Closes the bypass the critic review found |
| DrafterResolver | drafter key | `ROLE_SET_TEXT` on `agent-endpoint[mcp]` and `agent-context` | The agent publishes how to reach it |
| PayeeRegistry | sentinel key | `ROLE_UNREGISTER` on each payee token | Sentinel can prune a compromised payee |

Trust that remains with the organisation key, for the README's limits section: `ROLE_SET_RESOLVER`
and `ROLE_SET_SUBREGISTRY` on the `payees` token in OrgRegistry and on the parent in the ETH
registry. With them the key could repoint the whole payee subtree. Handing those to the guard too is
possible if the guard can call `setResolver` / `setSubregistry`; that is a C1 decision.

## 5. Records written by the ENS lane

| Name | Record | Value |
|---|---|---|
| each payee | `addr(60)` | payout address (initially the payee's own key) |
| each payee | `data("payment-preference")` | ENSIP-31: ERC-7930 v1 entries in preference order, Sepolia (`0xaa36a7`) |
| drafter | `addr(60)` | drafter key, which the settlement accepts as the run proposer |
| drafter | `text("agent-context")`, `text("agent-endpoint[mcp]")` | ENSIP-26 |
| drafter | `text("agent-registration[<erc7930 registry>][<agentId>]")` | `"1"`, ENSIP-25, pointing at the live ERC-8004 IdentityRegistry below |
| approver | `addr(60)` | approver key, whose EIP-712 signature the settlement accepts |
| sentinel | `addr(60)` | sentinel key |
| `<org>.eth` | `text("description")`, `text("url")` | what the organisation's payout tree is |

**ERC-8004 on Sepolia.** The testnet IdentityRegistry is live at
`0x8004A818BFB912233c491871b3d84c89A494BD9e` (ERC-1967 proxy, `name()` = `AgentIdentity`,
implementation `0x7274e874ca62410a93bd8bf61c69d8045e399c02`, checked 3 Dec 2026). The drafter registers
there and the ENSIP-25 record points at it, so C1 does not need to deploy its own registry.

## 6. What the ENS lane needs from the contracts lane (proposals until C1 confirms)

1. **AddrTimelockGuard, generalised for a payee subtree.**
   - `requestAddressChange(bytes dnsName, address newAddr)`: callable by the name's registry owner
     (the payee) or the organisation key. Records `executeAfter = now + delay`.
   - `vetoAddressChange(bytes32 changeId)`: sentinel only, while pending.
   - `executeAddressChange(bytes32 changeId)`: anyone, after the delay, if not vetoed; finds the
     name's resolver with `findResolver(dnsName)` and calls
     `IPermissionedResolver(resolver).setAddress(dnsName, 60, abi.encodePacked(newAddr))`.
   - The change applies only after the delay, so every reader of the ENS record (not only our
     settlement) sees an address that survived the veto window. The settlement can also refuse to pay
     a name with a pending change, using `hasPendingChange(node)`.
   - The ENS lane grants the guard its roles on each PayeeResolver once its address is in
     `deployments/sepolia.json` under `contracts.AddrTimelockGuard`.
2. **Run approval typed data.** The ENS lane's signer (`packages/witness`) produces:

   ```
   domain  = { name: "PayRun", version: "1", chainId: 11155111, verifyingContract: <settlement> }
   PayRun(bytes32 orgNode,bytes32 runId,address fundingToken,uint256 deadline,Payout[] payouts)
   Payout(string name,uint256 amount)
   ```

   `name` is the payee's full ENS name as a string, so the approver's wallet shows names; `amount` is
   in `fundingToken` units. No address appears anywhere in what the approver signs. If C1 prefers
   `bytes32 node` over `string name`, say so here; the wallet prompt would then show hashes, which is
   worse for the human approver.
   A test vector (inputs and the resulting digest) goes in `spec/` so C1's Foundry test asserts the
   same digest.
3. **Permit2.** Only needed if the treasury is an EOA that pulls funds per run. If idle funds sit in a
   settlement-owned Aave position, the approver's signature above is enough and Permit2 drops out.
   The signer supports both.

## 7. Read path C1's library should reproduce

`UniversalResolverProxy.findResolver(dnsName)` returns `(resolver, node, offset)`; then
`IExtendedResolver(resolver).resolve(dnsName, abi.encodeCall(multicall, ([addr(node), data(node, "payment-preference")])))`.
The pre-kickoff measurement of exactly this pair was 74,135 gas per payee. A run of N payees costs
about N times that for the reads alone.
