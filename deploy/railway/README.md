# vouch-api on Railway

The public API runs on Railway in the owner's own workspace, "Sailesh Sivakumar's Projects" (id `6d2963c5-6012-4b66-9a98-df59719c1ae4`, Hobby plan). It is project `vouchmarket`, service `vouch-api`, environment `production`. Never link or deploy it to another workspace.

## What runs where

- **Railway** runs `vouch-api`, and beside it `vouch-indexer` (the Ponder indexer in `apps/indexer`) and its Postgres. None of them holds a private key: they read the chain, and the API prepares unsigned transactions for wallets to sign.
- **hackbox-forge** (`deploy/forge`) runs `vouch-reporter`, `vouch-keeper` and `vouch-fleet`. These sign with the relayer, reporter, keeper and agent keys in `/etc/vouch/keys`, so keeping them there keeps every private key off Railway.

## Build and config

- **Service settings:** `deploy/railway/service.json` holds them: build from `deploy/railway/Dockerfile`, health-check `/v1/ready` for up to 25 minutes, restart on failure, and run one replica. `bun deploy/railway/configure.ts` applies them through Railway's API, and refuses unless the project is in the owner's workspace. Railway's `railway.json` (config as code) is deprecated and new services cannot opt into it, so the settings live on the service itself.
- **Image:** `oven/bun:1.4.5-slim`, carrying the workspace packages, `apps/` and `deployments/`. It runs `bun install --frozen-lockfile --production`, then starts `bun apps/api/src/main.ts` as the `bun` user.
- **Settings baked into the image:** `API_HOST=0.0.0.0` and `API_TRUST_PROXY=1`. Railway's edge overwrites `X-Forwarded-For` on every public request, so the rate limiter counts the real client. Railway provides `PORT`.
- **`API_WEB_KEY`** (service variable, at least 32 characters, set with `railway variable set --stdin API_WEB_KEY`) is the dashboard's server key. The web sends the same value from its server-only `VOUCH_API_KEY` (Vercel, Production) as `x-vouch-web-key` with its page renders' reads and its paymaster's IPO list, and reads (`GET`) carrying it skip the rate limiter; writes stay limited. Its `/api/v1` proxy passes on visitors' own reads, so it sends no key and stays limited. Without it every visitor's server-side page render is counted against the few outbound addresses Vercel's functions share, so a burst of visitors can drain one bucket and put pages on demo data. Rotate it by setting a new value in both places.
- **`RPC_URL`** (service variable) is a comma-separated list tried in order: `https://ethereum-sepolia-rpc.publicnode.com`, then `https://sepolia.gateway.tenderly.co`, then the owner's Alchemy endpoint as the last fallback. Set it with `railway variable set --stdin RPC_URL` so the key never lands on a command line or in a log.
- **Why Alchemy goes last for the API:** Alchemy's free tier allows 30M compute units a month and `eth_getLogs` spans of at most 10 blocks. The indexer reads 1,000-block spans and, measured on 4 Dec, spends about 2,170 CU every 30 s, about 190M CU a month. As the first RPC it would use up the month's allowance in about five days, and every log read would fail on it first. So the API reads from the public RPCs and uses Alchemy only when they fail. On the forge, the signers send transactions through Alchemy first (`SEPOLIA_WRITE_RPC_URLS`); those calls come to about 12M CU a month.
- **Public origin:** the API takes it from Railway's own `RAILWAY_PUBLIC_DOMAIN` (or `PUBLIC_API_URL`, if set) to recognise an agent's `agent-endpoint[mcp]` at `/mcp/<label>` as its own MCP server, so the ENS card's endpoint check can pass.
- **Permissions:** `PERMISSION_AGENTS=0x3Fbe8E068c42560A489023F05E7D4f87Fa0419b4=VouchMarket buyer` puts the market's session account in the grant form. Grants are kept in `PERMISSIONS_FILE=/data/permissions.json` on a volume mounted at `/data` on `vouch-api`, so they survive a restart. The image runs as the `bun` user and Railway mounts volumes as root, so the service also needs `RAILWAY_RUN_UID=0`; without it the write fails with `EACCES` and the API answers every grant registration with `unavailable`. None of the three is a secret.
- **`API_ALLOWED_ORIGINS`** is left unset, so the defaults apply: the dashboard on `vouchmarket.xyz` and on its Vercel host `vouchmarket.vercel.app`, the `vouchmarket-*-ss251s-projects.vercel.app` previews and localhost.

## Deploy

Deploy from a clean export of `main`:

```sh
V=$(mktemp -d); git archive main | tar -x -C "$V"; cd "$V"
railway link --workspace 6d2963c5-6012-4b66-9a98-df59719c1ae4 --project 970b85e7-79be-4443-8c75-0dda941f851f --service vouch-api --environment production
bun <checkout>/deploy/railway/configure.ts
railway up --detach --message "main $(git -C <checkout> rev-parse --short main)"
```

The indexer starts from the deployments' first block, so a new deployment needs a few minutes before it has data. `/v1/ready` answers 503 until the indexer's first pass ends, so Railway keeps the previous deployment serving until then and switches with no gap. That stops once the service has a volume: Railway never mounts one volume in two deployments, so it stops the old deployment first and the API answers nothing until the new one's first pass ends (the 5 Dec deploy took 11 minutes 39 seconds from upload to healthy, build included). A deploy whose indexer never catches up fails its health check after 25 minutes and the previous deployment stays live.

## vouch-indexer and Postgres

`vouch-indexer` runs Ponder (`apps/indexer`) and writes Sepolia's history into the project's Postgres; with `INDEXER_SOURCE=ponder` the API reads that history from Postgres instead of scanning the chain with eth_getLogs and block reads. Contract reads and ENS records still go through the API's `RPC_URL`.

- **Service settings:** `deploy/railway/indexer/service.json`: build from `deploy/railway/indexer/Dockerfile`, health-check Ponder's `/ready` (200 once the backfill has caught up), restart on failure, one replica, no public domain. Apply them with `bun deploy/railway/configure.ts deploy/railway/indexer/service.json`.
- **Schemas:** each deployment indexes into its own schema, named by `RAILWAY_DEPLOYMENT_ID`, and when it has caught up points the views in schema `vouch` at its tables. A redeploy therefore re-indexes beside the running one, from Ponder's RPC cache in Postgres, and Railway switches only once the new one is ready. The re-index is quick: the cache lives in the shared `ponder_sync` schema, so a fresh schema caught up 12,500 blocks in about 50 s locally. Ponder refuses to reuse a schema whose app has changed (a code change is enough), which is why each deployment names its own. `bunx ponder db prune` drops the schemas of old deployments.
- **Indexer variables:** `DATABASE_URL=${{Postgres.DATABASE_URL}}` (private network) and `ALCHEMY_API_KEY` (set with `--stdin`). The indexer reads from Tenderly's and ethpandaops' public Sepolia nodes first and from Alchemy after them, each capped at 10 requests a second, for the reason Alchemy goes last in `RPC_URL`; `PONDER_RPC_URLS` replaces the public nodes and `PONDER_ALCHEMY_FIRST=1` tries Alchemy first (see `apps/indexer/README.md`, RPC budget).
- **API variables for the cut-over:** `INDEXER_SOURCE=ponder`, `PONDER_DATABASE_URL=${{Postgres.DATABASE_URL}}`, `PONDER_SCHEMA=vouch`. With `INDEXER_SOURCE` unset or `rpc` the API indexes as before and never touches Postgres.

### First set-up

```sh
V=$(mktemp -d); git archive main | tar -x -C "$V"; cd "$V"
railway link --workspace 6d2963c5-6012-4b66-9a98-df59719c1ae4 --project 970b85e7-79be-4443-8c75-0dda941f851f --environment production
railway add --database postgres
railway add --service vouch-indexer
railway variables --service vouch-indexer --set 'DATABASE_URL=${{Postgres.DATABASE_URL}}'
printf %s "$ALCHEMY_API_KEY" | railway variable set --service vouch-indexer --stdin ALCHEMY_API_KEY
bun <checkout>/deploy/railway/configure.ts <checkout>/deploy/railway/indexer/service.json
railway up --service vouch-indexer --detach --message "indexer main $(git -C <checkout> rev-parse --short main)"
```

### Cut-over (only after the parity proof holds)

1. Deploy `vouch-api` from a main that has the Ponder source (an older API ignores `INDEXER_SOURCE`), and wait for `vouch-indexer` to report ready (its deployment turns healthy once Ponder's `/ready` answers 200).
2. Run the parity proof against it (`apps/api/scripts/ponder-parity.ts`, see `apps/indexer/README.md`): every endpoint identical at one pinned block, and `apps/api/scripts/history-check.ts --against <the public API>`: every history point the running API holds equals the indexer's.
3. `railway variables --service vouch-api --set INDEXER_SOURCE=ponder --set 'PONDER_DATABASE_URL=${{Postgres.DATABASE_URL}}' --set PONDER_SCHEMA=vouch`, then `bun deploy/railway/configure.ts` so the service's settings (the 60-minute health-check wait) land with the same deployment. Railway redeploys the API; `/v1/ready` stays 503 until its first pass over Ponder's tables ends (seconds), so the previous deployment serves until then.
4. Check `/v1/ready`, `/v1/health` and `/v1/market` on the public API, and that the API's log says "Reading chain history from the Ponder indexer's tables".

### Rollback: one step

```sh
railway variables --service vouch-api --set INDEXER_SOURCE=rpc
```

Railway redeploys the API with the eth_getLogs indexer it ran before; the previous deployment serves until the new one is ready. The indexer and Postgres keep running, and flipping the variable back to `ponder` cuts over again.

That deployment re-reads the chain from the first block: the rpc indexer keeps its ledger in memory and has no checkpoint to resume from. It takes about 20 minutes for the 12,369 blocks from 12264397 to today (block 12276766), a count that grows 300 blocks an hour, about 2.4% an hour. The service's health check waits 60 minutes for it (`healthcheckTimeout`: 3600, applied by `bun deploy/railway/configure.ts`): at 2.4% an hour the scan reaches that ceiling in about 42 hours, so the window holds for a day and a half without anyone looking at it. because the API answers `/v1/ready` 200 only when its first pass ends and Railway keeps the previous deployment in front until then. If a rollback misses even that window, the previous deployment stays; re-running the same command tries again. The one thing the rollback gives up is history since listing: `/v1/agents/:name/history` comes from the API's own head samples again, which start empty at each deployment, while `nav_sample` keeps every point for the next cut-over.

## Live stream

`/v1/stream` is Server-Sent Events, with a keep-alive comment every 15 seconds. Railway's edge can close it at any time (closes after 1.3, 9.5 and 15 minutes have been seen, and each deploy closes open streams). The browser's EventSource reconnects after the `retry:` delay and sends `Last-Event-ID`, and the server replays what the client missed.
