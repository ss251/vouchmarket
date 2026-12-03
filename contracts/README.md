# Contracts

A buyer agent pays a seller agent by the seller's ENS name. The settlement resolves the name on ENSv2 at payment time and swaps the buyer's token through a Uniswap v4 pool whose hook admits only these name-bound payments.

| Contract | Role |
|---|---|
| `src/VouchSettlement.sol` | Entry points `payByName` (Permit2 witness), `payByNameUnderMandate`, `payByNameFromCallerUnderMandate` (smart accounts within a principal's mandate) and `payByNameFromCaller` (smart accounts, no mandate). Refuses unresolvable, paused, wrong-asset and recently changed names. |
| `src/VouchHook.sol` | v4 hook (`beforeInitialize`, `beforeSwap`). Only the settlement may swap, only exact output, only to a name that passes the same rules; only the pool creator may create pools, at a fee of 1% or less. |
| `src/AddrTimelockGuard.sol` | Holds the address-setting role on ENSv2 resolvers. A name enrols itself; then the name (or the org key) requests a change, the sentinel can veto, and the change applies after a delay. The settlement pays only enrolled names. |
| `src/VouchPoolSeeder.sol` | Holds the canonical pool's liquidity for the deployer alone (a shared router would let anyone remove it). |
| `src/libraries/ENSv2ReaderLib.sol` | One round trip to read `addr`, `payment-preference` and `vouch-status`, with bounds-checked decoding of resolver output. |
| `src/libraries/ENSIP31ParserLib.sol` | ENSIP-31 / ERC-7930 payment-preference parser. |
| `src/libraries/PayeeRulesLib.sol` | The payee rules shared by the hook and the settlement. |

Interfaces for other lanes: `../spec/2026-12-03-c1-contract-interfaces.md`. Audit: `../spec/audits/`. Gas: `../docs/gas-report-sepolia-fork.md`.

## Test

```sh
git submodule update --init --recursive
forge test                                         # unit, fuzz and Sepolia fork tests
forge test --no-match-path 'test/fork/*'           # offline only
forge test --match-path test/fork/VouchSepoliaFork.t.sol --gas-report
```

The fork tests register their own ENSv2 names, deploy their own resolver and pool, and run against the live Sepolia ENSv2, Uniswap v4 PoolManager and Permit2. `SEPOLIA_RPC_URL` overrides the default public Tenderly gateway (it must serve historical state); `SEPOLIA_FORK_BLOCK` overrides the pinned block.

## Deploy (Sepolia)

```sh
export DEPLOYER_PRIVATE_KEY=...      # never commit it
export GUARD_ORG=0x...               # org key for AddrTimelockGuard
export GUARD_SENTINEL=0x...          # sentinel key; must differ from the org key
forge script script/DeployVouch.s.sol --rpc-url "$SEPOLIA_RPC_URL" --broadcast \
  --verify --verifier blockscout --verifier-url https://eth-sepolia.blockscout.com/api/
```

The script deploys AddrTimelockGuard, VouchSettlement and VouchHook (CREATE2-mined so its address carries the `beforeInitialize` and `beforeSwap` flags), wires the hook into the settlement once, creates the canonical pool between ENS's Sepolia test USDC and test DAI, seeds it through a deployer-owned VouchPoolSeeder, and writes the addresses to `deployments/sepolia.json` (merged into the repository's `deployments/sepolia.json` under `contracts`). After deployment the deployer holds no role except creating further VouchHook pools and managing the seed liquidity.
