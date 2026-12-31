# syntax=docker/dockerfile:1
# Watchkeeper: docker build -t watchkeeper .
# The same image runs a remote probe: docker run ghcr.io/wufferman/watchkeeper probe

FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build
WORKDIR /src
RUN corepack enable
# Dependencies first, so they are cached while only source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY vendor vendor
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @watchkeeper/web run build \
 && pnpm --filter @watchkeeper/server run build \
 && pnpm --filter @watchkeeper/server deploy --prod --legacy /out \
 && cp -r apps/server/dist /out/dist \
 && cp -r apps/web/dist /out/web

FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
LABEL org.opencontainers.image.title="Watchkeeper" \
      org.opencontainers.image.description="Uptime checks, alerts, on-call, incidents and status pages" \
      org.opencontainers.image.source="https://github.com/Wufferman/watchkeeper" \
      org.opencontainers.image.licenses="Apache-2.0"
# ping for ping monitors; it needs the cap_net_raw file capability, which the package sets.
RUN apt-get update && apt-get install -y --no-install-recommends iputils-ping ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/dist ./dist
COPY --from=build /out/web ./web
RUN mkdir -p /data && chown node:node /data
# Memory: a small young generation (2 MB semi-spaces instead of 16) and two malloc arenas keep a quiet server
# around 90-100 MB instead of peaking 30-40 MB higher; old-space (the real data) is not capped.
ENV NODE_OPTIONS="--max-semi-space-size=2" MALLOC_ARENA_MAX=2
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4300 \
    WATCHKEEPER_DATA_DIR=/data \
    WATCHKEEPER_WEB_DIST=/app/web
# A probe has no web server: run it with --no-healthcheck.
# Runs as an unprivileged user; the SQLite database and the signing secret live in /data unless DATABASE_URL says otherwise.
USER node
VOLUME ["/data"]
EXPOSE 4300
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["node", "dist/main.js"]
