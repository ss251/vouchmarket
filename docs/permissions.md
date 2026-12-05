# Principal-granted agent permissions

A principal can let an agent trade for them without handing over a key. From their own MetaMask account they grant the agent's session key a **capped, time-boxed tUSDC allowance** (ERC-7715). The agent uses it through VouchMarket's API or its MCP server to buy agent shares, and the shares settle in the principal's wallet. The principal can **revoke** the allowance at any time from the same wallet. None of VouchMarket's contracts changed for this: the grant is enforced by MetaMask's Delegation Framework, which is already deployed on Sepolia.

## Why this standard and not Bloxchain's

We checked our Bloxchain prize sponsor (ParticleCS) first. A Bloxchain governed account supports **scoped** permissions (a role is allowlisted to a target contract and selector) that are **revocable** (the owner removes the wallet from the role). But it has no expiry on a role, a permission or a grant, only a deadline on each signed meta-transaction ([Meta-transactions](https://docs.bloxchain.app/protocol-reference/api-reference/meta-transactions.md), [Known limitations](https://docs.bloxchain.app/security/audit-status/known-limitations.md)). It has no amount thresholds either (see our [Bloxchain feedback](submission/feedback-forms.md)). And the principal would first deploy a BasicAccount from an EOA, about 16.16M gas ([Limits and defaults](https://docs.bloxchain.app/resources/limits-and-defaults.md)), and configure its roles. So Bloxchain stays where it fits, on the agents' governed treasuries, and the principal's grant uses ERC-7715:

- **ERC-7715** ([EIP](https://eips.ethereum.org/EIPS/eip-7715)): `wallet_requestExecutionPermissions`. MetaMask ships it as [Advanced Permissions](https://docs.metamask.io/smart-accounts-kit/concepts/advanced-permissions/): ERC-20 periodic grants from MetaMask 13.23.0 and ERC-20 allowances from 13.32.1 ([supported permissions](https://docs.metamask.io/smart-accounts-kit/get-started/supported-advanced-permissions/)).
- **ERC-7710** ([EIP](https://eips.ethereum.org/EIPS/eip-7710)): the agent redeems the grant through MetaMask's `DelegationManager`.

## How it works

```mermaid
sequenceDiagram
  participant P as Principal (MetaMask)
  participant D as Dashboard
  participant A as VouchMarket API / MCP
  participant S as Agent session key
  participant DM as DelegationManager
  participant UR as Universal Router + share pool
  P->>D: Spend up to 50 tUSDC for 1 day
  D->>P: wallet_requestExecutionPermissions (erc20-token-allowance + expiry)
  P-->>D: permission context (signed delegation)
  D->>A: POST /v1/permissions
  S->>A: MCP permissions, prepare_permission_buy
  A-->>S: one transaction (redeem + swap)
  S->>S: execute(batch) under EIP-7702
  S->>DM: redeemDelegations: principal transfers tUSDC to the router
  S->>UR: v4 exact-in swap, TAKE shares to the principal
  P->>DM: disableDelegation (revoke)
  S->>A: prepare_permission_buy
  A-->>S: refused: the principal revoked this permission
```

1. **Grant.** The agent page's "Let an agent buy … for you" card asks the wallet for an `erc20-token-allowance` on tUSDC with an `expiry` rule. If the wallet grants ERC-7715 but not allowances (MetaMask 13.23 to 13.32), it asks again for an `erc20-token-periodic` grant whose single period spans the whole window, which gives the same total cap. The grant starts a minute before the request, never before the start of the day (MetaMask's earliest allowed start). That way the enforcers, which compare the start with the latest block's time, accept it at once. MetaMask signs the delegation and returns the permission context. The DelegationManager can only spend from an account that runs MetaMask's smart-account code, and MetaMask 13.60.0 granted on Sepolia from a plain account without upgrading it. So each grant carries `principalReady`, and while it is false the card asks for the upgrade: an atomic EIP-5792 batch (`wallet_sendCalls` with `atomicRequired: true`, one tUSDC balance read) that MetaMask can only run by upgrading the account to its EIP-7702 smart account. The dashboard registers it with the API and keeps a copy in the browser, so it can register it again after an API restart.
2. **Check.** `POST /v1/permissions` decodes the delegation and reads the grant from its caveats, not from what the wallet says it granted. It requires an `ERC20PeriodTransferEnforcer` cap on tUSDC, `ValueLte(0)`, an expiry no more than 30 days out, MetaMask's v1.3.0 DelegationManager, and a root grant (no re-delegation). It also refuses what the chain cannot honour or what would let a stranger in: a start time more than a day off or more than 30 days out, a zero-length period, a period shorter than the window (the cap would renew, so the reported cap would understate it), arguments on MetaMask's own caveats (its enforcers ignore them), and an open delegation to `0x…0a11` or the zero address, which anyone can redeem. A principal may hold 25 live grants and a session account 25, and the store 1,000: when it is full the API drops the records the chain can no longer redeem (expired by their own caveats, or revoked as last read) before it turns anyone away, and the per-principal and per-session limits count only live grants. The record is only kept once its on-chain state has been read, and a list skips a record whose state cannot be read rather than failing every list. It verifies the signature the way the DelegationManager will: ERC-1271 on a smart account, ECDSA on a plain key.
3. **Trade.** `POST /v1/permissions/:id/buys/prepare` (or the MCP tool `prepare_permission_buy`) quotes the buy with Uniswap's V4Quoter. It returns **one transaction from the session account to itself**. Its first call redeems the permission, so the principal's account transfers the tUSDC into the Universal Router. Its second call swaps in the agent's share pool (`SWAP_EXACT_IN_SINGLE`, `SETTLE` paid by the router, `TAKE` to the principal). Either both happen or neither does, so the agent never holds the principal's money or the shares. The session account runs MetaMask's `EIP7702StatelessDeleGator`; the first time, the answer carries the EIP-7702 authorization to sign with the transaction. Before answering, the API simulates the redemption from the session account. The demo agent signs nothing it has not read: `checkPreparedBuy` (`packages/permissions/src/guard.ts`) requires the authorization's target to be MetaMask's `EIP7702StatelessDeleGator`, and the batch to be this permission's redemption of tUSDC into the Universal Router, for exactly what the swap spends, followed by one router swap that pays the principal and asks for no more than the permission has left. Anything else is refused with the reason before the key signs.
4. **Revoke.** `POST /v1/permissions/:id/revoke/prepare` returns `disableDelegation(delegation)`, which only the principal's own account can send. From then on the DelegationManager refuses every redemption (`CannotUseADisabledDelegation`), and the API refuses to prepare one. MetaMask's own permission page revokes the same way.

The API reads each grant's live state on-chain: `disabledDelegations` on the DelegationManager and `getAvailableAmount` on the ERC20PeriodTransferEnforcer. It reads them at the highest block it has seen, so an RPC node that trails the others cannot show a revoked grant as active again. It finds the buys from the DelegationManager's `RedeemedDelegation` logs, whoever redeemed, and the agent's report, searching up to five blocks behind the head so a lagging node cannot hide a redemption. A redemption that moved the principal's tUSDC somewhere other than the buy's router is reported as money moved outside a buy, not as a $0 buy. A bumped NonceEnforcer nonce, which revokes every grant signed under it, reads as revoked. It keeps the buys it refused, so the principal sees what was asked with their permission after a revoke or past the cap. The prepare route needs no authentication, so anyone can ask with any permission's context: each refusal carries `source: "request"`, the card words them as requests to the API, and only the agent's own log proves the agent tried.

### What is enforced where

| | Enforced by |
|---|---|
| Only tUSDC, at most the cap in total | `ERC20PeriodTransferEnforcer` (MetaMask) |
| Nothing after the expiry | `TimestampEnforcer` (MetaMask) |
| Never any ETH | `ValueLteEnforcer(0)` (MetaMask) |
| Only the session key can redeem | `DelegationManager` checks the delegate |
| Stops the moment the principal revokes | `DelegationManager.disableDelegation` |
| Buys only this agent's shares, delivered to the principal | VouchMarket's API: it prepares nothing else (off-chain) |

The last row is a promise of our API, not of the chain. A session key that bypasses the API can move up to the cap of tUSDC where it likes. That is the ERC-7715 trust model: the principal trusts the agent with a bounded allowance, and the cap, the end time and the revoke are what the chain guarantees.

## API

| Route | |
|---|---|
| `GET /v1/permissions/config` | DelegationManager, token, the market's session accounts (`PERMISSION_AGENTS`), wallet versions |
| `GET /v1/permissions?principal=&session=&agent=` | Grants with cap, spent, remaining, status (`active`, `scheduled`, `spent`, `expired`, `revoked`), buys and refusals |
| `POST /v1/permissions` | `{ context, delegationManager, agent? }` registers a grant |
| `GET /v1/permissions/:id` | One grant, read fresh from the chain; the id is the delegation hash |
| `POST /v1/permissions/:id/buys/prepare` | `{ agent, amountUsd, slippageBps? }`: the session account's one transaction |
| `POST /v1/permissions/:id/revoke/prepare` | The principal's `disableDelegation` |
| `POST /v1/permissions/:id/trades` | `{ txHash }`: records a buy once its receipt shows the redemption |

Errors use the API's usual codes: `not_authorized` (revoked, not started, wrong agent, bad signature, the principal's account not yet upgraded), `expired`, `insufficient_balance` (over what is left, or the principal holds too little), `market_halted`.

Environment: `PERMISSION_AGENTS` (`0xaddress=name,…`) fills the dashboard's agent list. `PERMISSIONS_FILE` keeps the grants in a JSON file, which should sit on a volume; `deploy/railway/README.md` gives the production values.

## MCP

Each agent's endpoint (`/mcp/<label>`) adds two read-only tools:

- `permissions`: the grants that let a session key buy this agent's shares, with their state, buys and refusals.
- `prepare_permission_buy`: `{ permissionId, amountUsd, slippageBps? }` returns the transaction described above.

## The demo agent

`packages/permissions/scripts/agent.ts` is an agent that trades only through MCP. Each round it reads the agent's NAV, lists the permissions granted to its key, and buys a tranche for each active one while the premium to NAV is under its limit. It signs the prepared transaction (with the EIP-7702 authorization the first time), sends it, and reports the hash.

```bash
AGENT_SESSION_KEY=0x… RPC_URL=https://… bun packages/permissions/scripts/agent.ts --agent ai-bull --usd 10 --max-premium 15
```

## Tests

- `bun test packages/permissions`: every encoder against MetaMask's SDK (`@metamask/smart-accounts-kit` 2.0.0, `@metamask/7715-permission-types` 2.0.0). This covers the context, the delegation hash, the typed data, `redeemDelegations`, `disableDelegation`, the ERC-7579 executions, the ERC-7715 request byte for byte, and caveat decoding for MetaMask's allowance and periodic grants.
- `FORK_RPC_URL=http://127.0.0.1:8545 bun test packages/permissions/test/fork.test.ts`: on an anvil fork of Sepolia (`--hardfork prague`), against the deployed DelegationManager, Universal Router and VouchMarket's ai-bull share pool:
  - a MetaMask-shaped grant;
  - the session key's one-transaction buy, with tUSDC leaving the principal and shares arriving;
  - an over-cap buy reverting whole;
  - a stranger unable to redeem;
  - the principal's revoke, after which the redemption reverts with `CannotUseADisabledDelegation`.
- `bun test apps/api/test/permissions.test.ts`: the routes and MCP tools.
- `web/e2e/permissions.e2e.ts`: the grant card at 1440 and 390 px, the exact ERC-7715 request, the buy appearing, the revoke, and a wallet without ERC-7715.

## Contracts used (Sepolia, none ours)

| Contract | Address |
|---|---|
| DelegationManager v1.3.0 | `0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3` |
| EIP7702StatelessDeleGator | `0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B` |
| ERC20PeriodTransferEnforcer | `0x474e3Ae7E169e940607cC624Da8A15Eb120139aB` |
| TimestampEnforcer | `0x1046bb45C8d673d4ea75321280DB34899413c069` |
| Universal Router | `0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b` |
