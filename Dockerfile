FROM node:24.23.0-bookworm-slim AS build
WORKDIR /app
COPY package*.json tsconfig.base.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/widget/package.json apps/widget/
COPY packages/shared/package.json packages/shared/
RUN npm ci --include=dev
COPY apps/backend apps/backend
COPY apps/widget apps/widget
COPY packages/shared packages/shared
RUN npm run build -w @blue-lines/backend && npm run build -w @blue-lines/widget
RUN npm prune --omit=dev --workspace @blue-lines/backend --include-workspace-root=false

FROM node:24.23.0-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils util-linux \
    && /usr/bin/prlimit --as=201326592 --cpu=5 -- /usr/bin/pdftotext -v \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app/apps/backend
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/apps/backend/package.json .
COPY --from=build /app/apps/backend/dist dist
COPY --from=build /app/apps/widget/dist/widget.js /app/apps/widget/dist/widget.js
COPY --from=build /app/apps/widget/dist/legacy /app/apps/widget/dist/legacy
USER node
CMD ["node", "dist/server.js"]
