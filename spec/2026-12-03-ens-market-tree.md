# ENSv2 name tree for the agent market

Written Thu 3 Dec 2026, about 23:40 IST, by the ENS wiring lane (C2), after the switch back to the
agent-to-agent market (a buyer agent pays a seller agent by name). It supersedes sections 4 to 6 of
`2026-12-03-ens-wiring-interfaces.md`, which described PayRun. Sections 1 to 3 and 7 of that file
still hold. The PayRun tree under `payrundao.eth` stays registered on Sepolia as sunk test cost and
is recorded under `ensRetired` in `deployments/sepolia.json`.

## Tree

```
vouchmarket.eth               ETHRegistry. Owner: market key. Resolver: MarketResolver.
                              Subregistry: MarketRegistry (UserRegistry proxy).
  principal.vouchmarket.eth   The human. addr = principal key. Signs the buyer's mandate.
  buyer.vouchmarket.eth       The buyer agent. Name owned by the principal; resolves to the buyer
                              key; own BuyerResolver so the agent edits its ENSIP-26 texts.
  pricing.vouchmarket.eth     addr = pricing key. May edit each seller's payment-preference and price.
  sentinel.vouchmarket.eth    addr = sentinel key. May pause a seller and unregister its name.
  seller.vouchmarket.eth      A seller agent. Own SellerResolver. Name owned by the seller key.
```

More sellers are one config entry each (`packages/ens/config/market.sepolia.json`); each gets its
own SellerResolver, because a delegated role on a record key covers every name a resolver serves.

## Seller records (on its SellerResolver)

| Record | Value | Who may change it |
|---|---|---|
| `addr(60)` | seller treasury | market key now; AddrTimelockGuard only, once C1 deploys it (owner proposes, sentinel can veto, applies after the delay) |
| `data("payment-preference")` | ENSIP-31, ERC-7930 v1 entries; starts as Sepolia test USDC | pricing |
| `data("vouch-status")` | `0x01` active, `0x00` paused, empty = active | sentinel |
| `text("price")` | JSON list price, for example `{"amount":"2500000","asset":"eip155:11155111/erc20:0x240b…14aa","per":"request"}` (CAIP-19 asset id). The invoice from the endpoint is what gets paid; this is the advertised price. | pricing |
| `text("agent-context")` | what the seller sells (ENSIP-26) | seller |
| `text("agent-endpoint[mcp]")` | the seller's MCP invoice endpoint (ENSIP-26); set by the seller key once the endpoint is deployed | seller |

## Buyer, principal and helpers

| Name | Records |
|---|---|
| `buyer.vouchmarket.eth` | `addr(60)` = buyer key; `text("agent-context")`; the buyer may set `agent-context` and `agent-endpoint[mcp]`; ENSIP-25 `agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11524]` = `"1"` |
| `principal.vouchmarket.eth` | `addr(60)` = principal key; `text("description")` |
| `pricing.vouchmarket.eth`, `sentinel.vouchmarket.eth` | `addr(60)` = their keys, so a reader can check that the account holding a role on SellerResolver is the address the role's name resolves to |

## Agent identity (ERC-8004 and ENSIP-25)

Added Fri 4 Dec 2026, about 01:00 IST. The buyer and seller agents are registered in the ERC-8004
IdentityRegistry on Sepolia (`0x8004A818BFB912233c491871b3d84c89A494BD9e`, address from the
erc-8004/erc-8004-contracts README): buyer as agent 11524, seller as agent 11525. Each agent key
registered itself, so the registry's `agentWallet` is the agent's own key. The registration file is
an on-chain `data:` URI listing the ENS name as a service (and the MCP endpoint, once the seller
publishes one). The reverse link is the ENSIP-25 text record
`agent-registration[<ERC-7930 registry>][<agentId>]` = `"1"` on each name; the registry's ERC-7930
form on Sepolia is `0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e`. Script:
`packages/ens/scripts/register-agents.ts`; transactions under `ens.agents` in `deployments/sepolia.json`.

## What the contracts can rely on

- `findResolver("seller.vouchmarket.eth")` returns the SellerResolver; `resolve(name, multicall([addr, data("payment-preference"), data("vouch-status")]))` returns the three records the hook and settlement read.
- The principal's mandate is checked against `addr(principal.vouchmarket.eth)` and the buyer against `addr(buyer.vouchmarket.eth)`, if C1's settlement resolves them by name.
- Typed data for the payment witness and the mandate come from C1's `spec/2026-12-03-c1-contract-interfaces.md`; the signer in `packages/witness` follows that file.
