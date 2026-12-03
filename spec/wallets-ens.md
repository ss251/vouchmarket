# Sepolia wallets for the ENS lane (public addresses only)

Fresh keys generated after kickoff on Thu 3 Dec 2026. Private keys live outside the repository
on the operator's machine (`~/.config/agentic-markets/`, mode 0600). Funding comes from free
Sepolia faucets only. The contracts lane keeps its own wallets in `spec/wallets.md`.

## Agent market (`vouchmarket.eth`, live)

| Role | Address | Name | Notes |
|---|---|---|---|
| Market key | `0x2FEC019D1b4e08811d33C2a78B9d8869d12a7261` | owns `vouchmarket.eth` | Funded with 0.05 Sepolia ETH from Google Cloud's faucet; fans gas out to the others |
| Principal (the human) | `0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4` | `principal.vouchmarket.eth` | Owns `buyer.vouchmarket.eth`; signs the buyer's mandate; owner of the Bloxchain account |
| Buyer agent | `0xacCF14FD21Bf422f39006B5700FD581Cd45F5f31` | `buyer.vouchmarket.eth` | Holds the narrow `BUYER_AGENT` signer role on the Bloxchain account |
| Seller agent | `0x685b09087E803A7300032aae0De7Dc7FddD814E6` | `seller.vouchmarket.eth` | Owns its name; edits its ENSIP-26 texts; treasury address for now |
| Pricing | `0x42C4e49F586A385d7b6Ee6DD6686aD16c1972a54` | `pricing.vouchmarket.eth` | Edits each seller's `payment-preference` and `price` |
| Sentinel | `0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf` | `sentinel.vouchmarket.eth` | Pauses a seller (`vouch-status`), unregisters it, cancels held Bloxchain requests |
| Relayer | `0x4FF20581b3B55dd08f923E587e807a2bfa999587` | none | Bloxchain BROADCASTER: submits signed meta-transactions and pays their gas |
| Recovery | `0x6c6861903De3B391Ac2911849bb2903A50D9AC42` | none | Bloxchain RECOVERY; kept cold |
| Rogue | `0x36EF72677F5D9db92604AC396E783F3f834715b8` | none | Target of the rejected `transfer` in the demo; held by us, never funded |

## Retired (PayRun tree under `payrundao.eth`, still registered)

| Role | Address |
|---|---|
| Drafter agent | `0xF91dec7701cDfe70D9B8451BDb6d968366d531B7` |
| Approver | `0x2bDEf570c6008F8db5dEbe46fE77d9B9Ab135790` |
| Payee Alice | `0x9F44d3cE20992F859a79Cab25bD57d0494F9b6Fc` |
| Payee Bob | `0x8f2826DeCFB43f8964fd09cAaC5E648bcb5Af748` |
| Payee Carol | `0x4A1053C16fF28F8DdE3fD2FE75876c9B02559CDE` |
