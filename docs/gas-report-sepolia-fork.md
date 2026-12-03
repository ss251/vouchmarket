# Gas report, Sepolia fork

Measured 2026-12-03 on a fork of Sepolia at block 12,264,300 against the live ENSv2 Universal Resolver, a PermissionedResolver proxy deployed by the test, the Uniswap v4 PoolManager and Permit2. Reproduce with:

```sh
cd contracts
forge test --match-path test/fork/VouchSepoliaFork.t.sol --gas-report
```

The fork reads historical state through the public Tenderly gateway by default; set `SEPOLIA_RPC_URL` to use another archive-capable endpoint.

## What the numbers mean

- `ENSv2ReaderHarness.readPayee`: one live read of a seller's `addr`, `payment-preference` and `vouch-status` (UniversalResolverV2 `findResolver`, then one `resolve(multicall)` on the resolver), cold. 91,687 gas for three records. The pre-kickoff plan quoted about 74k for two records (`addr` and `payment-preference`) measured outside this repo.
- `VouchSettlement.payByName`: the whole payment, including the settlement's own ENS read, the AddrTimelockGuard checks, the Permit2 witness transfer, the v4 exact-output swap, the hook's second ENS read and the refund. The minimum row is a refused retry (`InvoiceAlreadySettled`).
- `payByNameUnderMandate`: the same with the principal's mandate checks and daily accounting.
- The VouchHook row is missing because the fork test places the hook at a flagged address with `deployCodeTo`, which the gas report does not track; its ENS read is the `readPayee` figure above.

## Report rows

```
| src/AddrTimelockGuard.sol:AddrTimelockGuard Contract |                 |        |        |        |         |
| Function Name                                        | Min             | Avg    | Median | Max    | # Calls |
| enroll                                               | 137127          | 137127 | 137127 | 137127 | 9       |
| executeAddressChange                                 | 24635           | 109699 | 109699 | 194764 | 2       |
| requestAddressChange                                 | 299516          | 299576 | 299576 | 299637 | 2       |
| vetoAddressChange                                    | 31390           | 31390  | 31390  | 31390  | 1       |
| src/VouchSettlement.sol:VouchSettlement Contract |                 |        |        |        |         |
| Function Name                                    | Min             | Avg    | Median | Max    | # Calls |
| observePayee                                     | 137237          | 152627 | 154337 | 154337 | 10      |
| payByName                                        | 147616          | 289716 | 293171 | 424908 | 4       |
| payByNameUnderMandate                            | 384221          | 406283 | 406283 | 428345 | 2       |
| test/utils/ENSv2ReaderHarness.sol:ENSv2ReaderHarness Contract |                 |       |        |       |         |
| Function Name                                                 | Min             | Avg   | Median | Max   | # Calls |
| readPayee                                                     | 91687           | 91687 | 91687  | 91687 | 5       |
```
