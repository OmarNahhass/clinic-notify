# Clinic Notify API: production image
#   docker build -t clinic-notify-api backend
#   docker run --env-file <secrets> clinic-notify-api                         # the API on port 5000
#   docker run --env-file <secrets> clinic-notify-api npm run migrate:prod    # database migrations, before each release
# Configuration comes only from environment variables (docs/DEPLOYMENT.md). Nothing secret is baked in.

# ---- Build: compile TypeScript, then drop dev dependencies ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ---- Run ----
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
# Production writes log files under ./logs (config/logger.ts); everything also goes to stdout
RUN mkdir logs && chown node:node logs
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:5000/health >/dev/null || exit 1
CMD ["node", "dist/server.js"]
