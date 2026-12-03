# Sepolia wallets (public addresses only)

Fresh keys generated after kickoff on Thu 3 Dec 2026. Private keys live outside the repository
on the operator's machine. Funding comes from free Sepolia faucets only.

| Role | Address | Used by | Notes |
|---|---|---|---|
| ENS deployer / organisation owner | `0x2FEC019D1b4e08811d33C2a78B9d8869d12a7261` | ENS lane | Funded with 0.05 Sepolia ETH from Google Cloud's faucet; fans gas out to the others |
| Drafter agent | `0xF91dec7701cDfe70D9B8451BDb6d968366d531B7` | `drafter.<org>.eth` | Proposes payout runs; cannot pay |
| Approver | `0x2bDEf570c6008F8db5dEbe46fE77d9B9Ab135790` | `approver.<org>.eth` | Signs a run with one EIP-712 signature |
| Sentinel | `0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf` | `sentinel.<org>.eth` | Vetoes address changes it does not recognise |
| Payee Alice | `0x9F44d3cE20992F859a79Cab25bD57d0494F9b6Fc` | `alice.payees.<org>.eth` | |
| Payee Bob | `0x8f2826DeCFB43f8964fd09cAaC5E648bcb5Af748` | `bob.payees.<org>.eth` | |
| Payee Carol | `0x4A1053C16fF28F8DdE3fD2FE75876c9B02559CDE` | `carol.payees.<org>.eth` | |
| Unknown recipient | `0x36EF72677F5D9db92604AC396E783F3f834715b8` | demo | Target of the "stolen key changes a payout address" scene; held by us, never funded |

The contracts lane adds its deployer here when it has one.
