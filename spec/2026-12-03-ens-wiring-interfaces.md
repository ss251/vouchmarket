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

## 4. Name tree (shared by both customer options)

```
<parent>.eth                 ETHRegistry, owner = deployer, resolver = OpsResolver,
                             subregistry = FleetRegistry (UserRegistry proxy)
  seller.<parent>.eth        FleetRegistry, resolver = SellerResolver (one name, delegated keys)
  pricing.<parent>.eth       FleetRegistry, resolver = OpsResolver
  sentinel.<parent>.eth      FleetRegistry, resolver = OpsResolver
```

The wiring scripts take the subname list from a config file, so a PayRun payee subtree is the
same code path with a different list: each payee whose records it edits itself gets its own
resolver; payees whose records only the organisation edits share one resolver.

### Roles granted by the ENS lane

| Contract | Account | Roles | Why |
|---|---|---|---|
| SellerResolver | `seller` key | `ROLE_SET_TEXT` on key `agent-endpoint[mcp]` | Seller edits its own endpoint |
| SellerResolver | `pricing` key | `ROLE_SET_DATA` on key `payment-preference` | Pricing agent edits ENSIP-31 only |
| SellerResolver | `sentinel` key | `ROLE_SET_DATA` on key `vouch-status` | Sentinel can pause payouts |
| SellerResolver | AddrTimelockGuard | root `ROLE_SET_ADDRESS`, `ROLE_SET_ADDRESS_ADMIN`, `ROLE_UPGRADE`, `ROLE_UPGRADE_ADMIN` | Only path to change `addr` is the delayed one |
| SellerResolver | deployer | the same four roles **revoked** after the guard holds them | Closes the bypass the critic review found |
| FleetRegistry | `sentinel` key | `ROLE_UNREGISTER` on the `seller` token | Sentinel can prune a compromised name |

What still trusts the deployer key (to be stated in the README's limits section): `ROLE_SET_RESOLVER`
for `seller` on FleetRegistry (it could point `seller` at a fresh resolver) and the parent's
`ROLE_SET_SUBREGISTRY` on the ETH registry. Moving those to the guard as well is optional and
cheap; C2 does it if C1's guard can call `setResolver`.

## 5. Records written by the ENS lane

On `seller.<parent>.eth` (SellerResolver):

| Record | Value |
|---|---|
| `addr(60)` | treasury address (initially the `seller` key's address) |
| `data("payment-preference")` | ENSIP-31: concatenated ERC-7930 v1 entries, for example the venue token then test-USDC on Sepolia |
| `data("vouch-status")` | `0x01` active, `0x00` paused; empty means active |
| `text("agent-context")` | one-line description plus a link to the repository |
| `text("agent-endpoint[mcp]")` | the MCP invoice endpoint URL |
| `text("agent-registration[<erc7930 registry>][<id>]")` | `"1"` once C1's ERC-8004 registry exists |
| `data("accounts[11155111]")` and `data("accounts[11155111][0x<lower>]")` | ENSIP-28 operated accounts with EIP-712 consent signatures |

## 6. What the ENS lane needs from the contracts lane

1. **AddrTimelockGuard ABI and constructor.** The wiring script grants the guard its roles, so it needs
   the deployed address in `deployments/sepolia.json` under `contracts.AddrTimelockGuard`. The guard must
   call `IPermissionedResolver.setAddress(bytes name, uint256 coinType, bytes addressBytes)` with a
   DNS-encoded name, as in the build spec.
2. **PayRun fit (proposal, only if PayRun is chosen).** PayRun needs a delayed address change for many
   payees. If the guard authorises a rotation by the payee's current registry owner
   (`UserRegistry.ownerOf(tokenId)`) instead of a single owner, one guard and one shared payee resolver
   cover the whole subtree, and the sentinel veto keeps working unchanged.
3. **Witness typehash.** The signer in `packages/witness` builds `VouchWitness` exactly as build spec
   section 2.2 states:
   `VouchWitness(bytes32 payeeDnsNameHash,bytes32 invoiceId,address tokenOut,uint256 exactAmountOut,bytes32 poolId,address poolHooks)`,
   with Permit2's witness type string
   `VouchWitness witness)TokenPermissions(address token,uint256 amount)VouchWitness(...)`.
   A test vector (inputs and the resulting EIP-712 digest) lands in `spec/` so C1's Foundry test can assert
   the same digest.

## 7. Read path C1's library should reproduce

`UniversalResolverProxy.findResolver(dnsName)` returns `(resolver, node, offset)`; then
`IExtendedResolver(resolver).resolve(dnsName, abi.encodeCall(multicall, ([addr(node), data(node,"payment-preference"), data(node,"vouch-status")])))`.
The pre-kickoff measurement for the two-record version was 74,135 gas; the three-record version is
expected to cost about 20k more.
