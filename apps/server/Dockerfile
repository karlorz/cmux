# syntax=docker/dockerfile:1

# Multi-stage Dockerfile for cmux server
# Optimized for Coolify deployment

# =============================================================================
# Stage 1: Install dependencies
# =============================================================================
FROM oven/bun:1 AS deps

WORKDIR /app

# Install build dependencies for native modules
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    jq \
    && rm -rf /var/lib/apt/lists/*

# Copy package files for workspace resolution (all workspaces required by frozen lockfile)
COPY package.json bun.lock .npmrc ./
COPY apps/client/package.json ./apps/client/
COPY apps/edge-router/package.json ./apps/edge-router/
COPY apps/edge-router-pvelxc/package.json ./apps/edge-router-pvelxc/
COPY apps/preview-proxy/package.json ./apps/preview-proxy/
COPY apps/server/package.json ./apps/server/
COPY apps/worker/package.json ./apps/worker/
COPY apps/www/package.json ./apps/www/
COPY packages/agent-sdk/package.json ./packages/agent-sdk/
COPY packages/claude-agent/package.json ./packages/claude-agent/
COPY packages/cmux/package.json ./packages/cmux/
COPY packages/convex/package.json ./packages/convex/
COPY packages/devsh-memory-mcp/package.json ./packages/devsh-memory-mcp/
COPY packages/e2b-client/package.json ./packages/e2b-client/
COPY packages/host-screenshot-collector/package.json ./packages/host-screenshot-collector/
COPY packages/mcp-server/package.json ./packages/mcp-server/
COPY packages/morphcloud-openapi-client/package.json ./packages/morphcloud-openapi-client/
COPY packages/pr-heatmap/package.json ./packages/pr-heatmap/
COPY packages/pve-lxc-client/package.json ./packages/pve-lxc-client/
COPY packages/pve-vm-client/package.json ./packages/pve-vm-client/
COPY packages/shared/package.json ./packages/shared/
COPY packages/vscode-extension/package.json ./packages/vscode-extension/
COPY packages/www-openapi-client/package.json ./packages/www-openapi-client/
COPY scripts/package.json ./scripts/

# Install production dependencies from the frozen lockfile with hoisted layout.
# Keeping bun.lock prevents transitive drift (e.g. convex-helpers vs convex).
# Hoisted layout keeps dependencies in root node_modules without a .bun store walk.
RUN bun install --production --ignore-scripts --frozen-lockfile --linker=hoisted

# =============================================================================
# Stage 2: Build native Rust module
# =============================================================================
# 1.97 satisfies recent crate MSRVs (e.g. kstring 2.0.4 needs rustc >= 1.96).
# Cargo.lock under native/core is gitignored, so Docker resolves from crates.io and
# must re-pin known-bad latest versions below.
FROM rust:1.97-slim-bookworm AS rust-builder

WORKDIR /app

# Install build dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libssl-dev \
    pkg-config \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Install Node.js for napi-rs CLI
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y nodejs \
    && rm -rf /var/lib/apt/lists/*

# Copy native module source
COPY apps/server/native/core/Cargo.toml apps/server/native/core/Cargo.lock* ./apps/server/native/core/
COPY apps/server/native/core/src ./apps/server/native/core/src
COPY apps/server/native/core/.cargo ./apps/server/native/core/.cargo

# Build native module
WORKDIR /app/apps/server/native/core
RUN npm install @napi-rs/cli
# Pin crates that break when Cargo.lock is absent and crates.io resolves "latest":
# - human_format 1.2.1 uses unstable let-chains feature
# - unicode-segmentation 1.13.0 uses unstable unsigned_is_multiple_of feature
# - home/kstring: keep MSRV-safe pins so older builders remain usable if the
#   base image is temporarily rolled back
RUN cargo update home --precise 0.5.11 && \
    cargo update human_format --precise 1.1.0 && \
    cargo update unicode-segmentation --precise 1.12.0 && \
    cargo update kstring --precise 2.0.2
RUN npx napi build --platform --release

# Verify native module was built successfully (supports both x64 and arm64)
# napi-rs produces index.linux-{arch}-gnu.node (e.g., index.linux-arm64-gnu.node)
RUN echo "[Dockerfile] Verifying native module build..." && \
    ls -la *.node && \
    NODE_FILE=$(ls index.linux-*.node 2>/dev/null | head -1) && \
    test -n "$NODE_FILE" && \
    echo "[Dockerfile] Native module verified: $NODE_FILE"

# =============================================================================
# Stage 3: Production
# =============================================================================
FROM oven/bun:1-slim AS production

WORKDIR /app

# Install minimal runtime dependencies including tzdata for timezone support
# curl is needed for Coolify healthchecks
# DEBIAN_FRONTEND=noninteractive prevents tzdata from prompting
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    tzdata \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user for security
RUN groupadd --gid 1001 cmux \
    && useradd --uid 1001 --gid cmux --shell /bin/bash --create-home cmux

# Copy hoisted node_modules from deps stage
COPY --from=deps /app/node_modules ./node_modules

# Copy workspace packages source code (runtime import closure of apps/server)
COPY packages/shared ./packages/shared
COPY packages/convex ./packages/convex
COPY packages/www-openapi-client ./packages/www-openapi-client
COPY packages/e2b-client ./packages/e2b-client
COPY packages/morphcloud-openapi-client ./packages/morphcloud-openapi-client
COPY packages/pve-lxc-client ./packages/pve-lxc-client

# Copy server source code
COPY apps/server ./apps/server

# Keep Bun's per-workspace node_modules for non-hoisted nested versions
COPY --from=deps /app/apps/server/node_modules ./apps/server/node_modules

# Copy compiled native module from rust-builder
COPY --from=rust-builder /app/apps/server/native/core/*.node ./apps/server/native/core/

# Copy root config files
COPY package.json bun.lock .npmrc ./

# Re-link @cmux workspace packages to local source
# This is necessary for subpath exports like @cmux/convex/api to resolve
RUN rm -rf node_modules/@cmux && mkdir -p node_modules/@cmux \
    && ln -s ../../packages/shared node_modules/@cmux/shared \
    && ln -s ../../packages/convex node_modules/@cmux/convex \
    && ln -s ../../packages/www-openapi-client node_modules/@cmux/www-openapi-client \
    && ln -s ../../packages/e2b-client node_modules/@cmux/e2b-client \
    && ln -s ../../packages/morphcloud-openapi-client node_modules/@cmux/morphcloud-openapi-client \
    && ln -s ../../packages/pve-lxc-client node_modules/@cmux/pve-lxc-client

# Set ownership to non-root user
RUN chown -R cmux:cmux /app

USER cmux

ENV NODE_ENV=production
ENV PORT=9776
# Default timezone (can be overridden via docker-compose or runtime)
# TZ env var is recognized by glibc/tzdata for timezone resolution
ENV TZ=Asia/Hong_Kong

EXPOSE 9776

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD bun -e "const net = require('net'); const s = net.createConnection(9776, 'localhost'); s.on('connect', () => process.exit(0)); s.on('error', () => process.exit(1));" || exit 1

CMD ["bun", "run", "apps/server/src/local-dev.ts"]
