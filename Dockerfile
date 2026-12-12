# syntax=docker/dockerfile:1

# Debian (glibc) rather than Alpine: argon2 ships glibc prebuilds, and the
# lockfile is resolved on a glibc host.
FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN chown node:node /app
USER node

# Development: compose bind-mounts the source over /app and keeps this
# image's node_modules in an anonymous volume; `tsx watch` reloads on save.
FROM base AS dev
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci
COPY --chown=node:node . .
EXPOSE 8010
CMD ["sh", "-c", "npm run keys && npm run db:migrate && npm run dev"]

FROM base AS build
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci
COPY --chown=node:node . .
RUN npm run build

# Production: compiled JavaScript, runtime dependencies only. Mount the key
# at /app/keys/platform.pem (or set PLATFORM_KEY_PATH) so it survives a
# redeploy; a generated one would change the kid on every new container.
FROM base AS prod
ENV NODE_ENV=production
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node drizzle ./drizzle
EXPOSE 8010
CMD ["sh", "-c", "node dist/cli/keys.js && node dist/cli/migrate.js && node dist/server.js"]
