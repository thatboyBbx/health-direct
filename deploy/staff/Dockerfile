FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/api/prisma apps/api/prisma
RUN npm ci --no-audit --no-fund && npm run db:generate -w api
COPY apps/api/src apps/api/src
COPY apps/api/scripts apps/api/scripts
COPY apps/api/tsconfig.json apps/api/nest-cli.json apps/api/
COPY apps/web/src apps/web/src
COPY apps/web/index.html apps/web/tsconfig.json apps/web/
RUN npm run build -w api && npm run build:staff -w web && install -d -m 0700 -o node -g node /app/.staff-test
ENV NODE_ENV=production
USER node
CMD ["node", "apps/api/scripts/staff-test.cjs", "serve"]
