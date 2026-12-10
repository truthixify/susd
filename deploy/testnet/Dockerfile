FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
COPY www/package.json www/package.json
RUN npm ci
COPY tsconfig*.json ./
COPY src src
COPY www www
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY --from=build /app/www/dist www/dist
COPY package.json ./
COPY bin/susd.mjs bin/susd.mjs
COPY deploy/testnet/entrypoint.mjs entrypoint.mjs
ENTRYPOINT ["node","entrypoint.mjs"]
