# vouch-api on Railway

The public API runs on Railway in the owner's own workspace, "Sailesh Sivakumar's Projects" (id `6d2963c5-6012-4b66-9a98-df59719c1ae4`, Hobby plan). It is project `vouchmarket`, service `vouch-api`, environment `production`. Never link or deploy it to another workspace.

## What runs where

- **Railway** runs `vouch-api` only. It holds no private keys: it reads the chain and prepares unsigned transactions for wallets to sign.
- **hackbox-forge** (`deploy/forge`) runs `vouch-reporter`, `vouch-keeper` and `vouch-fleet`. These sign with the relayer, reporter, keeper and agent keys in `/etc/vouch/keys`, so keeping them there keeps every private key off Railway.

## Build and config

- **Service settings:** `deploy/railway/service.json` holds them: build from `deploy/railway/Dockerfile`, health-check `/v1/ready` for up to 25 minutes, restart on failure, and run one replica. `bun deploy/railway/configure.ts` applies them through Railway's API, and refuses unless the project is in the owner's workspace. Railway's `railway.json` (config as code) is deprecated and new services cannot opt into it, so the settings live on the service itself.
- **Image:** `oven/bun:1.4.5-slim`, carrying the workspace packages, `apps/` and `deployments/`. It runs `bun install --frozen-lockfile --production`, then starts `bun apps/api/src/main.ts` as the `bun` user.
- **Settings baked into the image:** `API_HOST=0.0.0.0` and `API_TRUST_PROXY=1`. Railway's edge overwrites `X-Forwarded-For` on every public request, so the rate limiter counts the real client. Railway provides `PORT`.
- **`RPC_URL`** (service variable) is a comma-separated list tried in order: `https://ethereum-sepolia-rpc.publicnode.com`, then `https://sepolia.gateway.tenderly.co`, then the owner's Alchemy endpoint as the last fallback. Set it with `railway variable set --stdin RPC_URL` so the key never lands on a command line or in a log.
- **Why Alchemy goes last for the API:** Alchemy's free tier allows 30M compute units a month and `eth_getLogs` spans of at most 10 blocks. The indexer reads 1,000-block spans and, measured on 4 Dec, spends about 2,170 CU every 30 s, about 190M CU a month. As the first RPC it would use up the month's allowance in about five days, and every log read would fail on it first. So the API reads from the public RPCs and uses Alchemy only when they fail. On the forge, the signers send transactions through Alchemy first (`SEPOLIA_WRITE_RPC_URLS`); those calls come to about 12M CU a month.
- **Public origin:** the API takes it from Railway's own `RAILWAY_PUBLIC_DOMAIN` (or `PUBLIC_API_URL`, if set) to recognise an agent's `agent-endpoint[mcp]` at `/mcp/<label>` as its own MCP server, so the ENS card's endpoint check can pass.
- **Permissions:** `PERMISSION_AGENTS=0x3Fbe8E068c42560A489023F05E7D4f87Fa0419b4=VouchMarket buyer` puts the market's session account in the grant form. Grants are kept in `PERMISSIONS_FILE=/data/permissions.json` on a volume mounted at `/data` on `vouch-api`, so they survive a restart. The image runs as the `bun` user and Railway mounts volumes as root, so the service also needs `RAILWAY_RUN_UID=0`; without it the write fails with `EACCES` and the API answers every grant registration with `unavailable`. None of the three is a secret.
- **`API_ALLOWED_ORIGINS`** is left unset, so the defaults apply: production, the `vouchmarket-*-ss251s-projects.vercel.app` previews and localhost.

## Deploy

Deploy from a clean export of `main`:

```sh
V=$(mktemp -d); git archive main | tar -x -C "$V"; cd "$V"
railway link --workspace 6d2963c5-6012-4b66-9a98-df59719c1ae4 --project 970b85e7-79be-4443-8c75-0dda941f851f --service vouch-api --environment production
bun <checkout>/deploy/railway/configure.ts
railway up --detach --message "main $(git -C <checkout> rev-parse --short main)"
```

The indexer starts from the deployments' first block, so a new deployment needs a few minutes before it has data. `/v1/ready` answers 503 until the indexer's first pass ends, so Railway keeps the previous deployment serving until then and switches with no gap. That stops once the service has a volume: Railway never mounts one volume in two deployments, so it stops the old deployment first and the API answers nothing until the new one's first pass ends (the 5 Dec deploy took 11 minutes 39 seconds from upload to healthy, build included). A deploy whose indexer never catches up fails its health check after 25 minutes and the previous deployment stays live.

## Live stream

`/v1/stream` is Server-Sent Events, with a keep-alive comment every 15 seconds. Railway's edge can close it at any time (closes after 1.3, 9.5 and 15 minutes have been seen, and each deploy closes open streams). The browser's EventSource reconnects after the `retry:` delay and sends `Last-Event-ID`, and the server replays what the client missed.
