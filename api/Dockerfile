# Shoebox API: Bun + SQLite + sharp, with ffmpeg and libheif for videos and iPhone HEIC.
#
# Alpine keeps the image small: its ffmpeg + libheif add ~125 MB, versus ~500 MB on Debian
# (which drags in LLVM, Mesa GPU drivers and speech synthesis) or ~270 MB for static builds.
FROM oven/bun:1.3-alpine AS base
WORKDIR /app
# heif-convert decodes iPhone HEIC photos, which sharp's prebuilt libvips can't.
RUN apk add --no-cache ffmpeg libheif-tools

FROM base AS deps
COPY package.json bun.lock ./
# Keep only sharp's musl (Alpine) build; drop the glibc one.
RUN bun install --frozen-lockfile --production \
 && rm -rf node_modules/@img/sharp-linux-* node_modules/@img/sharp-libvips-linux-*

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
# The app runs as a non-root user (any uid, see SHOEBOX_UID), so the code must be world-readable.
# Don't trust the build machine's permissions: NAS shares often have ACLs that hide "others" bits.
RUN chmod -R a+rX /app/src /app/package.json \
 && mkdir -p /data && chown bun:bun /data
USER bun
VOLUME /data
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s \
  CMD bun -e "fetch('http://localhost:3001/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "src/server.ts"]
