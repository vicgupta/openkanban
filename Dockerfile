# OpenBoard Web — production image
# Build:  docker build -t openboard-web .
# Run:    docker run -p 8080:8080 -v openboard-data:/data -e TRUST_PROXY=1 openboard-web
# The app needs a persistent volume at /data for its SQLite database. Run a single replica.

FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATABASE_PATH=/data/app.sqlite

WORKDIR /app

# Runtime has zero npm dependencies; public/styles.css is prebuilt with Tailwind.
COPY package.json package-lock.json ./
COPY server.mjs db.mjs ./
COPY public ./public
COPY seed ./seed
COPY scripts ./scripts

RUN mkdir -p /data && chown -R node:node /data /app
USER node

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
