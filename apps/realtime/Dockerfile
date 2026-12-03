# syntax=docker/dockerfile:1.7
# Multi-stage production Dockerfile for SocialBook Socket.IO Realtime Service (@repo/realtime)
# Build from monorepo root: docker build -f apps/realtime/Dockerfile -t socialbook-realtime .

FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.25.1 --activate
WORKDIR /app

FROM base AS builder
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/db/package.json packages/db/package.json
COPY apps/realtime/package.json apps/realtime/package.json

RUN pnpm install --frozen-lockfile --filter @repo/realtime...

COPY packages/shared packages/shared
COPY packages/db packages/db
COPY apps/realtime apps/realtime

RUN pnpm --filter @repo/shared --filter @repo/db --filter @repo/realtime build

FROM base AS runner
ENV NODE_ENV=production
ENV REALTIME_PORT=4000

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node packages/shared/package.json packages/shared/package.json
COPY --chown=node:node packages/db/package.json packages/db/package.json
COPY --chown=node:node apps/realtime/package.json apps/realtime/package.json

RUN pnpm install --frozen-lockfile --prod --filter @repo/realtime... && chown -R node:node /app

COPY --from=builder --chown=node:node /app/packages/shared/dist packages/shared/dist
COPY --from=builder --chown=node:node /app/packages/db/dist packages/db/dist
COPY --from=builder --chown=node:node /app/apps/realtime/dist apps/realtime/dist

USER node
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const p=process.env.REALTIME_PORT||process.env.PORT||4000;fetch('http://127.0.0.1:'+p+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/realtime/dist/index.js"]
