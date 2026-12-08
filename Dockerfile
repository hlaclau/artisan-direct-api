FROM oven/bun:1.4.2-slim
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts

COPY tsconfig.json drizzle.config.ts ./
COPY drizzle ./drizzle
COPY src ./src

ENV NODE_ENV=production
EXPOSE 3000

# Apply migrations, then start the API
CMD ["sh", "-c", "bun run src/scripts/migrate.ts && bun run src/index.ts"]
