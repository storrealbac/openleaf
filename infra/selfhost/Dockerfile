# The Node relay (apps/relay-node) for a home server. Build from the repository root:
#   docker build -f infra/selfhost/Dockerfile -t openleaf-relay .
# Written, not yet built or run. See apps/relay-node/README.md.

FROM node:24.14.1-bookworm-slim AS build
ENV DO_NOT_TRACK=1
# Bun installs the packages (the version of "packageManager" in package.json); Node runs the relay.
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY . .
# Only the relay and what it needs at run time; no build scripts run. Bun's isolated install
# (bunfig.toml) links each package's dependencies with relative links, so the copies below keep them.
RUN bun install --frozen-lockfile --production --ignore-scripts --filter @app/relay-node

FROM node:24.14.1-bookworm-slim
ENV NODE_ENV=production DO_NOT_TRACK=1 PORT=8788 HOST=0.0.0.0
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/relay-core ./packages/relay-core
COPY --from=build /app/apps/relay-node ./apps/relay-node
USER node
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Node runs the TypeScript sources directly (type stripping); the workspace layout is kept
# so @core/relay-core resolves outside node_modules.
CMD ["node", "apps/relay-node/src/main.ts"]
