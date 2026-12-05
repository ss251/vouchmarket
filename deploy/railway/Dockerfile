# vouch-api on Railway. Build context: the repository root (railway.json points here).
FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY package.json bun.lock tsconfig.json ./
COPY patches patches
COPY packages packages
COPY apps apps
COPY deployments deployments
COPY docs/api.md docs/api.md
COPY web/public/llms.txt web/public/llms.txt
RUN bun install --frozen-lockfile --production
ENV API_HOST=0.0.0.0 \
    API_TRUST_PROXY=1 \
    NODE_ENV=production
USER bun
CMD ["bun", "apps/api/src/main.ts"]
