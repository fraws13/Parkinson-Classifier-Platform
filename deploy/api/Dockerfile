# Keep generation, migration and runtime on the same musl/OpenSSL ABI.
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
RUN apk upgrade --no-cache && apk add --no-cache openssl
WORKDIR /app

FROM base AS workspace
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/

FROM workspace AS web-build
RUN npm ci -w apps/web
COPY apps/web/index.html apps/web/vite.config.js apps/web/
COPY apps/web/src apps/web/src
RUN npm run build -w apps/web && test -f apps/web/dist/index.html

FROM workspace AS api-build
# Prisma is the API's only devDependency. The one-shot migrate service uses this image.
RUN npm ci -w apps/api --include=dev
COPY apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma/schema.prisma apps/api/prisma/
RUN npm run db:generate -w apps/api

FROM base AS runtime
COPY --from=api-build /app/ ./
COPY --from=web-build /app/apps/web/dist apps/web/dist
COPY contracts/feature_schema.json contracts/dataset_split.json contracts/patients_seed.json contracts/
COPY apps/api/prisma/migrations apps/api/prisma/migrations
COPY apps/api/prisma/seed.js apps/api/prisma/configure-demo.js apps/api/prisma/
COPY deploy/api/migrate-and-grant.mjs apps/api/
COPY apps/api/src apps/api/src
# The integration runner executes npm test inside the deployed API container.
COPY apps/api/test/*.test.js apps/api/test/
WORKDIR /app/apps/api
ENV HOST=0.0.0.0
ENV PORT=3001
ENV NODE_ENV=production
EXPOSE 3001
USER node
# Node is PID 1 (graceful SIGTERM / X-05). Schema changes run in the one-shot `migrate` service.
CMD ["node", "src/server.js"]
