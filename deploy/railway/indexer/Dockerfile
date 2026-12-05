# vouch-indexer (Ponder) on Railway. Build context: the repository root.
FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY package.json bun.lock tsconfig.json ./
COPY patches patches
COPY packages packages
COPY apps apps
COPY deployments deployments
RUN bun install --frozen-lockfile --production && chown -R bun:bun /app
ENV NODE_ENV=production
WORKDIR /app/apps/indexer
USER bun
# Each Railway deployment indexes into its own schema and, once caught up, points the views schema at it.
CMD ["sh", "-c", "exec bun --bun ponder start --schema \"${RAILWAY_DEPLOYMENT_ID:-${DATABASE_SCHEMA:-vouch_local}}\" --views-schema \"${PONDER_VIEWS_SCHEMA:-vouch}\" --port \"${PORT:-42069}\" --log-format json"]
