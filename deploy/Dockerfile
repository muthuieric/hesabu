# Builds the web app and the API into one small image. Run from the project folder by deploy/docker-compose.yml.
FROM node:22-slim AS build
WORKDIR /app
COPY api/package*.json api/
COPY web/package*.json web/
RUN npm ci --prefix api && npm ci --prefix web
COPY api api
COPY web web
RUN npm run build --prefix web && npm run build --prefix api && npm prune --omit=dev --prefix api

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app/api
COPY --from=build /app/api/package.json ./
COPY --from=build /app/api/node_modules node_modules
COPY --from=build /app/api/dist dist
COPY --from=build /app/api/src src
COPY --from=build /app/api/assets assets
COPY --from=build /app/web/dist /app/web/dist
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
