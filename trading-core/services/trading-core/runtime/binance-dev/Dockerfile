# Build only from a preloaded, host-qualified Node base image. No dependency fetch.
ARG NODE_BASE
FROM ${NODE_BASE}
WORKDIR /app
COPY dist/services/trading-core/ /app/dist/services/trading-core/
COPY trading-core/services/trading-core/runtime/binance-dev/ /app/trading-core/services/trading-core/runtime/binance-dev/
ENV NODE_ENV=production
USER 10001:10001
ENTRYPOINT []
