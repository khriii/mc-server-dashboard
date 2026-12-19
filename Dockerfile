# Stage 1: Build frontend (React + Vite + Tailwind)
FROM node:22-alpine AS frontend-builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts --no-audit --no-fund; fi
COPY vite.config.ts tsconfig.json ./
COPY frontend ./frontend
RUN npm run build:frontend

# Stage 2: Build backend (TypeScript -> JS)
FROM node:22-alpine AS backend-builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts --no-audit --no-fund; fi
COPY backend ./backend
RUN npm run build:backend

# Stage 3: Production runtime
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache python3 make g++ curl \
  && addgroup -g 999 -S docker 2>/dev/null || true

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev --no-audit --no-fund; fi \
  && apk del python3 make g++

COPY --from=frontend-builder /app/dist/public ./dist/public
COPY --from=backend-builder /app/dist/server ./dist/server

RUN mkdir -p /app/data/backups /app/data/sftp /srv/minecraft/servers

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://localhost:3000/api/health || exit 1

CMD ["node", "dist/server/index.js"]
