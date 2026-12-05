# Clinical Core & Auth (+ frontend statico in apps/web/dist)
FROM node:22-bookworm AS web-build
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
RUN npm ci
COPY apps/web apps/web
# Build from workspace root so hoisted Vite/deps resolve correctly
RUN npm run build -w apps/web && test -f apps/web/dist/index.html

FROM node:22-bookworm
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# prisma is a devDependency: keep it available for generate/migrate
RUN npm ci -w apps/api --include=dev
COPY apps/api apps/api
COPY contracts contracts
COPY --from=web-build /src/apps/web/dist /app/apps/web/dist
RUN test -f /app/apps/web/dist/index.html
WORKDIR /app/apps/api
RUN npx prisma generate
ENV HOST=0.0.0.0
ENV PORT=3001
ENV NODE_ENV=production
EXPOSE 3001
CMD ["sh", "-c", "npx prisma migrate deploy && node src/server.js"]
