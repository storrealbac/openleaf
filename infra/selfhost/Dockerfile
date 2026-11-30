# The Node relay (apps/relay-node) for a home server. Build from the repository root:
#   docker build -f infra/selfhost/Dockerfile -t openleaf-relay .
# Written, not yet built or run. See apps/relay-node/README.md.

FROM node:24.14.1-bookworm-slim AS build
ENV DO_NOT_TRACK=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.0.9 --activate
COPY . .
# Only the relay and what it needs at run time; no build scripts run.
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter @app/relay-node...

FROM node:24.14.1-bookworm-slim
ENV NODE_ENV=production DO_NOT_TRACK=1 PORT=8788 HOST=0.0.0.0
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/relay-core ./packages/relay-core
COPY --from=build /app/apps/relay-node ./apps/relay-node
USER node
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Node runs the TypeScript sources directly (type stripping); the workspace layout is kept
# so @core/relay-core resolves outside node_modules.
CMD ["node", "apps/relay-node/src/main.ts"]
