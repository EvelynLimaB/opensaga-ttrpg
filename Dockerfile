# --- build stage -----------------------------------------------------------
# Compiles TypeScript and builds/installs native modules. This stage carries the
# toolchain (g++, make, -dev headers) and must never reach the final image.
FROM node:22-slim AS build

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ libopus-dev libsodium-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
# esbuild's install script can exec the binary while it is still open on
# overlayfs, failing with ETXTBSY. Foreground scripts run lifecycle scripts
# serially, which avoids the race.
RUN npm ci --foreground-scripts

COPY tsconfig.json ./
COPY src/ ./src/

RUN npx tsc

# Drop the compiler and type packages once the output exists: they are the
# single biggest chunk of node_modules and are useless at runtime.
RUN npm prune --omit=dev

# --- runtime stage ---------------------------------------------------------
# Only what the bot needs to run: Node, the compiled output, production
# node_modules and the shared libraries the native addons link against.
FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    libopus0 libsodium23 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

CMD ["node", "dist/index.js"]
