FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
COPY src/ ./src/
COPY public/ ./public/
USER node
ENV HOST=0.0.0.0
EXPOSE 3000
CMD ["node", "src/server.mjs"]
