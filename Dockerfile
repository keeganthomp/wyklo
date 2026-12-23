FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
FROM base AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build:cloud && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM base
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/start.mjs /app/dist/monitor.mjs /app/LICENSE ./
USER node
CMD ["node", "start.mjs"]
