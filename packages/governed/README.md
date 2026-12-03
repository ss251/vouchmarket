# Governed buyer account (Bloxchain)

The buyer agent (`buyer.vouchmarket.eth`) does not hold the money it spends. Its treasury is a
Bloxchain governed account: a `BasicAccount` clone minted from Bloxchain's official `BasicFactory`
on Ethereum Sepolia. The principal, the human at `principal.vouchmarket.eth`, owns the account.
The agent holds one narrow signer role and nothing else.

## Who does what

| Role on the account | Key | Can do |
|---|---|---|
| `OWNER_ROLE` | principal `0x6F7B…C1c4` | Signs policy changes; signs the one-time token allowance for VouchSettlement; approves or cancels a held payment, either by signature at once or on-chain with `approveTimeLockExecution` after the one-day timelock |
| `BROADCASTER_ROLE` | relayer `0x4FF2…9587` | Submits signed requests and pays their gas; cannot sign anything that moves funds |
| `RECOVERY_ROLE` | recovery `0x6c68…AC42` | Ownership recovery only; kept cold |
| `BUYER_AGENT` | buyer agent `0xacCF…5f31` | (a) signs `payByNameFromCallerUnderMandate` on VouchSettlement, which settles at once inside the principal's mandate; (b) files `payByNameFromCaller` as a held request. It has **no approve step on (b)**, before or after the delay, and no grant on `transfer` or `approve` |
| `VOUCH_SENTINEL` | sentinel `0xB431…8Bcf` | Cancels a held (b) payment, on-chain or by signature |

After the one-day timelock, only `OWNER_ROLE` can execute a held payment (`approveTimeLockExecution`).
Before it, the principal's `SIGN_META_APPROVE` signature, submitted by the relayer, settles it.

Both payment selectors are allowlisted to the VouchSettlement contract only, and `approve` only to
the payment token (Sepolia test USDC). An empty allowlist denies everything.

## Where each rule lives

| Rule | Enforced by |
|---|---|
| Which keys may act, which functions the account may call, on which contracts | this account (Bloxchain roles, actions, allowlists) |
| Which payments wait for the principal | this account: path (b) has a request step for the agent and approve steps only for the owner |
| Per-invoice cap, daily budget, seller scope | VouchSettlement, from the principal's EIP-712 mandate (path a). Bloxchain policies have no amount thresholds, so the cap is not built twice |
| The seller's name resolves at payment time, its address has not changed recently, the swap is hook-gated | VouchSettlement and VouchHook, on both paths |

## Setup

Keys are JSON files outside the repository, in `~/.config/agentic-markets/` (mode 0600); roles used here:
`principal`, `relayer`, `recovery`, `buyer`, `sentinel`, `rogue`. RPC defaults to public Sepolia endpoints (`RPC_URL` overrides).

```sh
bun install
bun packages/governed/scripts/mint-account.ts --yes          # principal mints the account (about 77M gas on Sepolia)
bun packages/governed/scripts/configure-policy.ts --yes      # principal signs, relayer submits; re-run once VouchSettlement is deployed
bun packages/governed/scripts/demo-rejected-transfer.ts --yes
```

Each script prints its plan without `--yes`, reads the account first, sends only what is missing, and records addresses and
transactions under `governed` in `deployments/sepolia.json`. Rehearse against an anvil fork with
`RPC_URL=http://127.0.0.1:8545 DEPLOYMENTS_FILE=/some/path.json`.

Contract addresses come only from `official-deployed-addresses.json` in `@bloxchain/contracts` 2.0.0 (catalog `createx-v1.1.0`),
through `@bloxchain/sdk` 2.0.2.

## On Sepolia

- Account: [`0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2`](https://sepolia.etherscan.io/address/0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2)
- Mint: [`0x5c09c3f5…74b4`](https://sepolia.etherscan.io/tx/0x5c09c3f5929191901a44760799d7977ee68efe65e6e63493ab112545ce6374b4) (BasicFactory `0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8`)
- Policy, guard batch (register `approve`, allowlist the token): [`0x32848b51…f0afb`](https://sepolia.etherscan.io/tx/0x32848b516e9a0eb758684ee255ba09e94ae8ed73ef892146fd9f48a93adf0afb)
- Policy, role batch (`BUYER_AGENT`, `VOUCH_SENTINEL` and their grants): [`0x096d8ea3…0deb`](https://sepolia.etherscan.io/tx/0x096d8ea33eea678708f6d644191be59d2c04555480ce03c66a91792e34fb0deb)
- **Rejected on-chain**: the agent signs `transfer(rogue, 1 USDC)` from the account and the relayer submits it. The account reverts with `SignerNotAuthorized(buyer)` and no token moves: [`0xb9112abe…9fec`](https://sepolia.etherscan.io/tx/0xb9112abec20f00dde4e8fdc55eb2c5caf13a9a265c874f387a3497ccc39f9fec)

The allowed payments (path a), the cap refusal from VouchSettlement and the held-then-approved payment (path b) follow
once VouchSettlement is on Sepolia.
