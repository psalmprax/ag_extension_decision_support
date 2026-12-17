# Node 22 bundles npm 10 with vulnerable transitive dependencies. The build stages use a
# pinned, patched npm; the production stage removes npm and npx (see there).
FROM node:22-slim AS node-base
# Upgrade base-image packages that have a Debian fix the image does not carry yet
# (pcre2, perl; PAM for CVE-2025-6020, fixed in 1.5.2-6+deb12u3; zstd for CVE-2026-124851,
# fixed in 1.5.4+dfsg2-5+deb12u1; zlib for CVE-2026-85091, fixed in 1:1.2.13.dfsg-1+deb12u1;
# util-linux for CVE-2026-53613, fixed in 2.38.1-5+deb12u4; glibc for CVE-2026-136270, fixed in
# 2.36-9+deb12u15; shadow's login and passwd for CVE-2026-150246, fixed in 1:4.13.1+dfsg1-0+deb12u1).
RUN apt-get update && apt-get install -y --no-install-recommends libpcre2-8-0 perl-base libpam-modules libpam-modules-bin libpam-runtime libpam0g libzstd1 zlib1g \
      bsdutils libblkid1 libmount1 libsmartcols1 libuuid1 mount util-linux libc-bin libc6 login passwd \
    && rm -rf /var/lib/apt/lists/*
ARG NPM_VERSION=11.19.1
RUN npm install --global npm@${NPM_VERSION} --no-audit --no-fund \
    && npm install --global undici@6.29.1 --no-audit --no-fund \
    && NPM_ROOT="$(npm root -g)" \
    && rm -rf "${NPM_ROOT}/npm/node_modules/undici" \
    && mv "${NPM_ROOT}/undici" "${NPM_ROOT}/npm/node_modules/undici" \
    && npm cache clean --force

# ============================================================
# Stage 1: Dependencies — install production dependencies
# ============================================================
FROM node-base AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates curl ffmpeg && rm -rf /var/lib/apt/lists/*

# Build context is the MONOREPO ROOT (see docker-compose: context: ..) so the shared
# API contract can be vendored into the image. All paths below are root-relative.
ARG BACKEND_DIR=ag-extension-dashboard/src/backend

# Copy only dependency manifests first for maximum layer caching
COPY ${BACKEND_DIR}/package*.json ./
COPY ${BACKEND_DIR}/vendor/ ./vendor/
COPY ${BACKEND_DIR}/prisma/ ./prisma/

ENV npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000 \
    npm_config_fetch_timeout=300000 \
    npm_config_maxsockets=5
RUN for attempt in 1 2 3 4 5; do \
      echo "==> [backend deps] npm ci attempt $attempt of 5..." && \
      npm ci --omit=dev --no-audit --no-fund && break || { \
        if [ "$attempt" -ge 5 ]; then \
          echo "❌ [backend deps] npm ci failed after $attempt attempts" >&2; \
          exit 1; \
        fi; \
        echo "⚠️ [backend deps] npm ci failed on attempt $attempt; cleaning cache and retrying in 10s..." >&2; \
        npm cache clean --force 2>/dev/null || true; \
        sleep 10; \
      }; \
    done && npx prisma generate

# ============================================================
# Stage 2: Build — install devDeps + compile TypeScript
# ============================================================
FROM node-base AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates curl ffmpeg && rm -rf /var/lib/apt/lists/*

ENV npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000 \
    npm_config_fetch_timeout=300000 \
    npm_config_maxsockets=5
ARG BACKEND_DIR=ag-extension-dashboard/src/backend
COPY ${BACKEND_DIR}/package*.json ./
COPY ${BACKEND_DIR}/vendor/ ./vendor/
COPY ${BACKEND_DIR}/prisma/ ./prisma/

# Install ALL dependencies including devDeps
RUN for attempt in 1 2 3 4 5; do \
      echo "==> [backend build] npm ci attempt $attempt of 5..." && \
      npm ci --no-audit --no-fund && break || { \
        if [ "$attempt" -ge 5 ]; then \
          echo "❌ [backend build] npm ci failed after $attempt attempts" >&2; \
          exit 1; \
        fi; \
        echo "⚠️ [backend build] npm ci failed on attempt $attempt; cleaning cache and retrying in 10s..." >&2; \
        npm cache clean --force 2>/dev/null || true; \
        sleep 10; \
      }; \
    done

# Generate Prisma client
RUN npx prisma generate

# Shared API contract (zod) — vendored by scripts/sync-shared-api.js during `npm run build`
COPY ag-extension-shared/src/api/ ./shared-src/api/

# Copy source code
COPY ${BACKEND_DIR}/ ./

# Build TypeScript
RUN npm run build

# ============================================================
# Stage 3: Development — hot-reload with ts-node-dev
# ============================================================
FROM node-base AS development
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates curl ffmpeg gdal-bin && rm -rf /var/lib/apt/lists/*

# Install dependencies with devDeps for ts-node-dev
ENV npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000 \
    npm_config_fetch_timeout=300000 \
    npm_config_maxsockets=5
ARG BACKEND_DIR=ag-extension-dashboard/src/backend
COPY ${BACKEND_DIR}/package*.json ./
COPY ${BACKEND_DIR}/vendor/ ./vendor/
COPY ${BACKEND_DIR}/prisma/ ./prisma/
RUN for attempt in 1 2 3 4 5; do \
      echo "==> [backend dev] npm install attempt $attempt of 5..." && \
      npm install --no-audit --no-fund && break || { \
        if [ "$attempt" -ge 5 ]; then \
          echo "❌ [backend dev] npm install failed after $attempt attempts" >&2; \
          exit 1; \
        fi; \
        echo "⚠️ [backend dev] npm install failed on attempt $attempt; cleaning cache and retrying in 10s..." >&2; \
        npm cache clean --force 2>/dev/null || true; \
        sleep 10; \
      }; \
    done
RUN npx prisma generate

# Copy all source for hot-reload
COPY ${BACKEND_DIR}/ ./
# Shared API contract for the dev image (predev hook vendors it into src/shared-api)
COPY ag-extension-shared/src/api/ ./shared-src/api/

# /app/uploads exists before the chown, so a backend_uploads volume mounted there starts
# owned by the app user in development too.
RUN mkdir -p /app/uploads && chown -R node:node /app
USER node

EXPOSE 3001
CMD ["npm", "run", "dev"]

# ============================================================
# Stage 4: Production — minimal runtime image
# ============================================================
FROM node-base AS production
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini curl ffmpeg gdal-bin && rm -rf /var/lib/apt/lists/*

# Files are copied in already owned by the app user. A `chown -R /app` afterwards
# rewrote every file of node_modules into a second layer: about 4.5 minutes on the
# stage host, enough to push the deploy past its SSH time limit, and a bigger image.
# /app itself stays writable for what the app creates at runtime. /app/uploads exists
# in the image, owned by the app user, so a new named volume mounted there (compose:
# backend_uploads) starts with the same owner and the app can write to it.
RUN mkdir -p /app/uploads && chown node:node /app /app/uploads

# Copy production node_modules
COPY --chown=node:node --from=deps /app/node_modules ./node_modules

# Copy compiled output + prisma schema
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node --from=build /app/package*.json ./
COPY --chown=node:node --from=build /app/prisma ./prisma
COPY --chown=node:node --from=build /app/prisma.config.ts ./prisma.config.ts
ARG BACKEND_DIR=ag-extension-dashboard/src/backend
COPY --chown=node:node ${BACKEND_DIR}/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

# The app runs on node alone: migrations and the seed call ./node_modules/.bin/prisma.
# npm and npx leave the runtime image, and with them npm's bundled tar (GHSA-25mm-r35j-6hgm,
# high): every tar 7 from 7.5.22 is affected, the fix is only in tar 8, and no npm release
# uses tar 8 yet. tar 8 is a new API, so it cannot be swapped into npm as undici is above.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

USER node

EXPOSE 3001

# tini for signal handling; entrypoint applies pending migrations before boot.
ENTRYPOINT ["/usr/bin/tini", "--", "/app/docker-entrypoint.sh"]
CMD ["node", "dist/index.js"]
