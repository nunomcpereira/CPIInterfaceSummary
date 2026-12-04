FROM node:20-alpine AS deps
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY public ./public
# Run as the image's unprivileged "node" user. Code stays root-owned (read-only
# for the app); only /app itself is writable, for llm.log and the SQLite
# WAL/SHM files created next to the mounted insight_cache.db.
RUN chown node:node /app
USER node

EXPOSE 50900
CMD ["node", "server/index.js"]
