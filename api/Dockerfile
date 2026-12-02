# Shoebox API: Bun + SQLite + sharp, with ffmpeg and libheif for videos and iPhone HEIC.
FROM oven/bun:1.3-debian AS base
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libheif-examples ca-certificates \
 && rm -rf /var/lib/apt/lists/*

FROM base AS deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM base AS dev
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
ENV DATA_DIR=/data PORT=3001 TZ=UTC
CMD ["bun", "--watch", "src/server.ts"]

FROM base AS prod
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production DATA_DIR=/data PORT=3001 TZ=UTC
RUN mkdir -p /data && chown bun:bun /data
USER bun
VOLUME /data
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s \
  CMD bun -e "fetch('http://localhost:3001/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "src/server.ts"]
