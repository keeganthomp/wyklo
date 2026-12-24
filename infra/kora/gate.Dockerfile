FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
ENV NODE_ENV=production
COPY gate.mjs /app/gate.mjs
USER node
CMD ["node", "/app/gate.mjs"]
