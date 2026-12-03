# Gas report, Sepolia fork

Measured 2026-12-03 on a fork of Sepolia at block 12,264,300 against the live ENSv2 Universal Resolver, a PermissionedResolver proxy deployed by the test, the Uniswap v4 PoolManager and Permit2. Reproduce with:

```sh
cd contracts
forge test --match-path test/fork/VouchSepoliaFork.t.sol --gas-report
```

The fork reads historical state through the public Tenderly gateway by default; set `SEPOLIA_RPC_URL` to use another archive-capable endpoint.

## What the numbers mean

- `ENSv2ReaderHarness.readPayee`: one live read of a seller's `addr`, `payment-preference` and `vouch-status` (UniversalResolverV2 `findResolver`, then one `resolve(multicall)` on the resolver), cold. 91,005 gas for three records. The pre-kickoff plan quoted about 74k for two records (`addr` and `payment-preference`) measured outside this repo.
- `VouchSettlement.payByName`: the whole payment, including the settlement's own ENS read, the AddrTimelockGuard checks, the Permit2 witness transfer, the v4 exact-output swap, the hook's second ENS read and the refund. The minimum row is a refused retry (`InvoiceAlreadySettled`).
- `payByNameUnderMandate`: the same with the principal's mandate checks and daily accounting.
- The VouchHook row is missing because the fork test places the hook at a flagged address with `deployCodeTo`, which the gas report does not track; its ENS read is the `readPayee` figure above.

## Report rows

```
| src/AddrTimelockGuard.sol:AddrTimelockGuard Contract |                 |        |        |        |         |
| Function Name                                        | Min             | Avg    | Median | Max    | # Calls |
| executeAddressChange                                 | 24644           | 108388 | 108388 | 192132 | 2       |
| requestAddressChange                                 | 274134          | 274297 | 274297 | 274461 | 2       |
| vetoAddressChange                                    | 31352           | 31352  | 31352  | 31352  | 1       |
| src/VouchSettlement.sol:VouchSettlement Contract |                 |        |        |        |         |
| Function Name                                    | Min             | Avg    | Median | Max    | # Calls |
| observePayee                                     | 136687          | 152077 | 153787 | 153787 | 10      |
| payByName                                        | 31948           | 263737 | 300929 | 421142 | 4       |
| payByNameUnderMandate                            | 380591          | 402632 | 402632 | 424673 | 2       |
| test/utils/ENSv2ReaderHarness.sol:ENSv2ReaderHarness Contract |                 |       |        |       |         |
| Function Name                                                 | Min             | Avg   | Median | Max   | # Calls |
| readPayee                                                     | 91005           | 91005 | 91005  | 91005 | 4       |
```
