FROM docker.io/library/node@sha256:40168539433ce47c04c4106f8ca42aee6f493cff42c08dede9e1f2ca0398b05b
WORKDIR /app/trading-core/services/trading-core
COPY services/trading-core/package.json services/trading-core/package-lock.json ./
RUN npm ci --no-audit --no-fund
RUN ln -s /app/trading-core/services/trading-core/node_modules /app/node_modules
COPY packages /app/trading-core/packages
COPY services/trading-core/src ./src
COPY services/trading-core/migrations ./migrations
COPY services/trading-core/scripts/local-db-utils.ts services/trading-core/scripts/smoke-local-postgres.ts ./scripts/
COPY services/trading-core/dev/core-docker/core-dev-worker.mjs services/trading-core/dev/core-docker/core-dev-health.mjs services/trading-core/dev/core-docker/core-dev-smoke.mjs services/trading-core/dev/core-docker/core-dev-strategy-paper.mjs services/trading-core/dev/core-docker/compass-paper-gate.mjs ./scripts/
COPY services/trading-core/dev/white-rabbit/qualified-candidates.mjs services/trading-core/dev/white-rabbit/compass-adapter.mjs ./scripts/
COPY services/trading-core/dev/white-rabbit/qualified-m15.mjs ./scripts/
COPY services/trading-core/dev/dashboard ./dashboard
COPY services/trading-core/dev/white-rabbit/hummingbot-m1.mjs services/trading-core/dev/white-rabbit/wr-hummingbot-runtime.mjs services/trading-core/dev/white-rabbit/federated-market-data-authority.mjs ./scripts/
COPY services/trading-core/tsconfig.json ./
RUN npm run build
USER node
CMD ["node", "scripts/core-dev-worker.mjs"]
