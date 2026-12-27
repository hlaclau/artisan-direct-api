# ArtisansDirect – API

> **Fictional school project** for the _Front/Back Coordination_ course at Ynov. The assignment requires the project to be split into two repositories: this one (back-end) and [artisan-direct-client](https://github.com/hlaclau/artisan-direct-client) (front-end).

Back-end of **ArtisansDirect**, a platform connecting clients with craftspeople: artisan search, service requests, quotes, scheduling, payment and reviews.

This repository contains the API and business logic.

## Stack

- [Bun](https://bun.sh) – runtime and package manager
- [Hono](https://hono.dev) + TypeScript (strict)
- [Zod](https://zod.dev) + [`@hono/zod-openapi`](https://github.com/honojs/middlewares/tree/main/packages/zod-openapi) – validation and OpenAPI contract
- [Better Auth](https://www.better-auth.com) – email/password and Google sign-in
- [Drizzle ORM](https://orm.drizzle.team) – schema and migrations
- [Vitest](https://vitest.dev) – tests
- [Oxlint](https://oxc.rs) (lint) and [Prettier](https://prettier.io) (format)
- [Lefthook](https://lefthook.dev) + [commitlint](https://commitlint.js.org) (git hooks)
- [mise](https://mise.jdx.dev) – tool versions and tasks
- [Docker Compose](https://docs.docker.com/compose/) – local PostgreSQL/PostGIS

## Quickstart

Needs [mise](https://mise.jdx.dev) and [Docker](https://docs.docker.com/get-docker/). Checked on a fresh clone:

```sh
mise install && mise run install
cp .env.example .env            # set BETTER_AUTH_SECRET (32+ chars)
mise run services               # PostGIS on :5432
mise run db:migrate             # tables and trades
mise run dev                    # http://localhost:3000 (try /health, /docs)
mise run db:seed:admin          # optional: set ADMIN_EMAIL and ADMIN_PASSWORD in .env first
```

Then start the web client from [artisan-direct-client](https://github.com/hlaclau/artisan-direct-client) (`cp .env.example .env && mise run dev`, http://localhost:5173). Or run the whole stack in containers, with both repos cloned side by side:

```sh
docker compose -f docker-compose.full.yml up --build   # web :5173, API :3000
```

## Getting started

1. Install [mise](https://mise.jdx.dev/getting-started.html) and [Docker](https://docs.docker.com/get-docker/)
2. Clone the repository and install everything:

```sh
git clone git@github.com:hlaclau/artisan-direct-api.git
cd artisan-direct-api
mise trust
mise install      # installs the pinned Bun version
mise run install  # installs dependencies and git hooks
cp .env.example .env
```

Edit `.env`: set `BETTER_AUTH_SECRET` to a random string of 32+ characters (`openssl rand -base64 32`). Google sign-in also needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (see [Authentication](#authentication)).

3. Start the local services, **apply the database migrations** and start the API:

```sh
mise run services    # docker compose up -d
mise run db:migrate  # creates the tables (users, sessions...), required before first run
mise run dev
```

The migrations in `drizzle/` are not applied automatically: run `mise run db:migrate` on first setup, after pulling new migrations, and after `mise run services:reset`. Without it, auth requests fail with `relation "user" does not exist`. The tests don't need it, they migrate their own container.

The API runs on http://localhost:3000. Try `curl localhost:3000/health`.

| Service    | URL                                                        |
| ---------- | ---------------------------------------------------------- |
| PostgreSQL | `postgres://artisan:artisan@localhost:5432/artisan_direct` |

## Environment variables

Copy `.env.example` to `.env`.

| Variable               | Description                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `PORT`                 | API port (default `3000`)                                                           |
| `DATABASE_URL`         | PostgreSQL connection string                                                        |
| `BETTER_AUTH_URL`      | Public base URL of the API (used for OAuth callback)                                |
| `TRUSTED_ORIGIN`       | Web client origin allowed by CORS and Better Auth (default `http://localhost:5173`) |
| `BETTER_AUTH_SECRET`   | Random string of 32+ characters, signs sessions                                     |
| `GOOGLE_CLIENT_ID`     | Google OAuth client ID                                                              |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret                                                          |
| `ADMIN_EMAIL`          | Email of the admin created by `mise run db:seed:admin`                              |
| `ADMIN_PASSWORD`       | Password of that admin                                                              |

## API contract

The OpenAPI document is served at http://localhost:3000/openapi.json, with interactive docs ([Scalar](https://scalar.com)) at http://localhost:3000/docs. The Better Auth endpoints (`/api/auth/*`) are merged into the same document, under the **Auth** tag. Routes are declared with `createRoute` from `@hono/zod-openapi`, so request validation, TypeScript types and the spec all come from the same Zod schemas. The client generates its types from this document.

Code is organised by bounded context under `src/modules/<context>/`.

## Authentication

[Better Auth](https://www.better-auth.com) is mounted at `/api/auth/*` (config in `src/auth.ts`). Sessions are cookie-based and stored in PostgreSQL.

- All endpoints are listed in the Scalar docs at `/docs` (tag **Auth**)
- Email/password: `POST /api/auth/sign-up/email`, `POST /api/auth/sign-in/email`
- Google: `POST /api/auth/sign-in/social` with `{ "provider": "google", "callbackURL": "..." }` returns the Google URL to redirect to
- Session: `GET /api/auth/get-session`, sign out with `POST /api/auth/sign-out`

### Google sign-in setup

1. In the [Google Cloud Console](https://console.cloud.google.com/auth/clients/create), create an OAuth client of type **Web application**
2. Add the authorized redirect URI `http://localhost:3000/api/auth/callback/google` (and the production one later)
3. While the consent screen is in _Testing_, add your Google account under **Audience → Test users**
4. Put the credentials in `.env`:

```
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

### Database

Schema is in `src/db/schema.ts`, migrations in `drizzle/`.

- After changing the schema: `mise run db:generate`, then `mise run db:migrate`
- After changing Better Auth plugins/options: `mise run auth:generate` to refresh the auth tables, then generate a migration
- Browse the data with `mise run db:studio` (opens https://local.drizzle.studio)
- After changing the schema, refresh the diagram below with `mise run docs:schema` (the pre-commit hook does it for you, CI fails if it's stale)

![Database schema](docs/database-schema.svg)

The diagram is generated from `src/db/schema.ts` with [Pele](https://github.com/obsidianmd/pele) (`scripts/render-db-schema.ts`).

## Tasks

Run `mise tasks` to list them all.

| Command                      | Description                                                          |
| ---------------------------- | -------------------------------------------------------------------- |
| `mise run auth:generate`     | Regenerate the Drizzle auth schema from src/auth.ts                  |
| `mise run build`             | Type-check and build for production                                  |
| `mise run check`             | Lint + format check                                                  |
| `mise run ci`                | Lint, format check, typecheck, tests, build and schema diagram check |
| `mise run db:generate`       | Generate a SQL migration from the Drizzle schema                     |
| `mise run db:migrate`        | Apply migrations to the local database                               |
| `mise run db:studio`         | Browse the database with Drizzle Studio                              |
| `mise run docs:schema`       | Render the database schema diagram to docs/                          |
| `mise run docs:schema:check` | Fail if the schema diagram is out of date                            |
| `mise run dev`               | Start the API with hot reload                                        |
| `mise run fmt`               | Format with prettier                                                 |
| `mise run fmt:check`         | Check formatting with prettier                                       |
| `mise run install`           | Install dependencies and git hooks                                   |
| `mise run lint`              | Lint with oxlint                                                     |
| `mise run lint:fix`          | Lint and auto-fix with oxlint                                        |
| `mise run services`          | Start local services (PostgreSQL/PostGIS)                            |
| `mise run services:down`     | Stop local services (data is kept)                                   |
| `mise run services:reset`    | Stop local services and delete their data                            |
| `mise run start`             | Run the production build                                             |
| `mise run test`              | Run tests once                                                       |
| `mise run test:coverage`     | Run tests once with coverage (text, lcov, json)                      |
| `mise run test:watch`        | Run tests in watch mode                                              |
| `mise run typecheck`         | Type-check with tsc                                                  |

## Git hooks

Installed by `mise run install` through Lefthook:

- **pre-commit**: lints and formats staged files (fixes are re-staged automatically)
- **commit-msg**: rejects messages that don't follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)

## Tests

Tests live next to the code as `*.test.ts`. Routes are tested without starting a server via `app.request()`.

Integration tests run against a throwaway PostGIS container (Testcontainers) with the migrations applied, so they never touch your dev database. Docker is required.

The Google sign-in flow is tested end to end (`src/auth.google.test.ts`) by faking Google's token endpoint, so no real credentials or network are needed. Test credentials are set in `vitest.config.ts`.

Testcontainers uses your active Docker context automatically (Colima, OrbStack and Docker Desktop all work). Set `DOCKER_HOST` yourself to override it.

## CI

GitHub Actions runs lint, format, typecheck, test and build as parallel jobs on every Pull Request and on `master`. Run `mise run ci` locally to run them all before pushing.

## Documentation

- [Architecture](docs/architecture.md)
- [Domain model](docs/domain-model.md) (bounded contexts, aggregates, glossary)
- [Project status](docs/PROJECT_STATUS.md)
- [Database schema](docs/database-schema.svg)

## Links

- Jira: [ADP – ArtisansDirect Platform](https://ynov-coordination-front-back.atlassian.net/jira/software/projects/ADP)
- Front-end: [artisan-direct-client](https://github.com/hlaclau/artisan-direct-client)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for branch, commit and Pull Request conventions.
