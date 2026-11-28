FROM node:24.11.1-alpine AS build

WORKDIR /app

# Install from the committed lockfile before copying frequently changing sources.
COPY package.json package-lock.json ./
RUN npm ci

# The TypeScript build includes unit/integration test sources and build configs.
# QA evidence, design references, and local agent files are intentionally omitted.
COPY index.html vite.config.ts postcss.config.js tailwind.config.js vitest.config.ts vitest.integration.config.ts playwright.config.ts tsconfig.json tsconfig.app.json tsconfig.node.json ./
COPY src ./src
COPY public ./public
COPY tests/unit ./tests/unit
COPY tests/integration ./tests/integration
COPY tests/e2e ./tests/e2e
COPY tests/domain-integration ./tests/domain-integration
COPY tests/setup.ts ./tests/setup.ts

RUN npm run build

FROM nginx:stable-alpine AS runtime

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ /usr/share/nginx/html/

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
