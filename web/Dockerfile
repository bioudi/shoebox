# Shoebox web: serves the React app and proxies /api to the api container.
FROM oven/bun:1.3-slim AS base
WORKDIR /app

FROM base AS dev
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
CMD ["bun", "--hot", "server.ts"]

FROM base AS prod
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY server.ts ./
COPY src ./src
# Runs as a non-root user, so make the code world-readable whatever the build machine's permissions.
RUN chmod -R a+rX /app/src /app/server.ts /app/package.json
ENV NODE_ENV=production PORT=3000
USER bun
EXPOSE 3000
CMD ["bun", "server.ts"]
