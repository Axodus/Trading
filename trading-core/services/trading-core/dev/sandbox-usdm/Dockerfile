FROM axodus-core-dev-core:latest
USER root
COPY services/trading-core/src/execution/providers/binance/ContinuousBinanceDemoProvider.ts /app/trading-core/services/trading-core/src/execution/providers/binance/ContinuousBinanceDemoProvider.ts
COPY services/trading-core/dev/sandbox-usdm/one-shot.mjs services/trading-core/dev/sandbox-usdm/demo-transport.mjs services/trading-core/dev/sandbox-usdm/demo-lifecycle.mjs services/trading-core/dev/sandbox-usdm/demo-lifecycle.test.mjs services/trading-core/dev/sandbox-usdm/demo-db-smoke.mjs /app/trading-core/services/trading-core/scripts/
RUN npm run build
USER node
CMD ["node", "scripts/demo-lifecycle.mjs", "--demo-once"]
