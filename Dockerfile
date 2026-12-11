# Telemetry server. Build from the repository root:
#   docker build -t telemetry .
# Keys come from the environment at run time (see server/.env.example). Nothing secret is baked in.

FROM node:22-slim AS build
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production PORT=8787 DATA_DIR=/data RECORDINGS_DIR=/app/recordings
WORKDIR /app/server
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/dist ./dist
COPY server/package.json ./
COPY server/assets ./assets
# The clips the app offers under "Play a recording".
COPY recordings/sample /app/recordings/sample
# /data is a mounted volume in production, owned by root, so the process runs as root inside the container.
RUN mkdir -p /data
EXPOSE 8787
CMD ["node", "dist/index.js"]
