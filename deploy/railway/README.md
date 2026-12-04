# vouch-api on Railway

The public API runs on Railway in the owner's own workspace, "Sailesh Sivakumar's Projects" (id `6d2963c5-6012-4b66-9a98-df59719c1ae4`, Hobby plan). It is project `vouchmarket`, service `vouch-api`, environment `production`. Never link or deploy it to another workspace.

## What runs where

- **Railway** runs `vouch-api` only. It holds no private keys: it reads the chain and prepares unsigned transactions for wallets to sign.
- **hackbox-forge** (`deploy/forge`) runs `vouch-reporter`, `vouch-keeper` and `vouch-fleet`. These sign with the relayer, reporter, keeper and agent keys in `/etc/vouch/keys`, so keeping them there keeps every private key off Railway.

## Build and config

- **Build:** `railway.json` at the repository root selects `deploy/railway/Dockerfile`, health-checks `/v1/health` and restarts the service on failure.
- **Image:** `oven/bun:1.4.5-slim`, carrying the workspace packages, `apps/` and `deployments/`. It runs `bun install --frozen-lockfile --production`, then starts `bun apps/api/src/main.ts` as the `bun` user.
- **Settings baked into the image:** `API_HOST=0.0.0.0` and `API_TRUST_PROXY=1`. Railway's edge overwrites `X-Forwarded-For` on every public request, so the rate limiter counts the real client. Railway provides `PORT`.
- **`RPC_URL`** (service variable) is a comma-separated list tried in order: Alchemy's Sepolia endpoint first, then `https://ethereum-sepolia-rpc.publicnode.com,https://sepolia.gateway.tenderly.co`. Set it with `railway variable set --stdin RPC_URL` so the key never lands on a command line or in a log.
- **`API_ALLOWED_ORIGINS`** is left unset, so the defaults apply: production, the `vouchmarket-*-ss251s-projects.vercel.app` previews and localhost.

## Deploy

Deploy from a clean export of `main`:

```sh
V=$(mktemp -d); git archive main | tar -x -C "$V"; cd "$V"
railway link --workspace 6d2963c5-6012-4b66-9a98-df59719c1ae4 --project vouchmarket --service vouch-api --environment production
railway up --detach --message "main $(git -C <checkout> rev-parse --short main)"
```

The indexer starts from the deployments' first block, so for a few minutes after each deploy `/v1/health` answers 200 with `"ok": false`. The health check passes as soon as the server is listening.

## Live stream

`/v1/stream` is Server-Sent Events, with a keep-alive comment every 15 seconds. Railway's edge holds a request open for up to 15 minutes while data flows, then closes it. The browser's EventSource reconnects after the `retry:` delay and sends `Last-Event-ID`, and the server replays what the client missed.
