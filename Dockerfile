# Builds the remote: the front end with Vite, then a small Node server that serves it and talks to the TVs.
#
#   docker build -t samsung-remote .
#   docker run -d --name samsung-remote -p 8083:3000 -v ./data:/data --restart unless-stopped samsung-remote
#
# Or use ./deploy.sh to push it to the home registry. TVs, pairing tokens and settings live in /data.

# Step 1: build the front end (this part is thrown away afterwards).
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Step 2: the server, with only its runtime packages.
FROM node:24-alpine
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache su-exec && npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY relay ./relay
COPY --from=build /app/dist ./dist
COPY entrypoint.sh /entrypoint.sh
# The server runs as "node" (uid 1000): entrypoint.sh fixes the mounted /data's owner, then drops to it.
RUN chmod +x /entrypoint.sh && mkdir -p /data && chown node /data
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "server/index.js"]
