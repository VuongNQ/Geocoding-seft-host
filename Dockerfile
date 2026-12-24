FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY src/ ./src/
COPY public/ ./public/
COPY scripts/benchmark-parser.mjs ./scripts/benchmark-parser.mjs
COPY examples/parser-benchmark.json ./examples/parser-benchmark.json
COPY scripts/benchmark-geocode.mjs ./scripts/benchmark-geocode.mjs
COPY examples/geocode-benchmark.json ./examples/geocode-benchmark.json
RUN mkdir -p /app/cache && chown node:node /app/cache
USER node
ENV HOST=0.0.0.0
EXPOSE 3000
CMD ["node", "src/server.mjs"]
