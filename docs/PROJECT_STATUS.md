# Project status (2026-12-27)

Source: Jira project ADP and merged or open GitHub pull requests in both repos.

## By epic

| Epic                                                 | Done                                                                                                                            | In progress                                                                                                           | Not started                                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| ADP-1 Scoping and tech choices                       | Repos, tooling, auth, DB setup, CI coverage, API contracts, DB diagram, deployment                                              | DDD docs (ADP-25, 33, 37, 38), architecture (ADP-128), front routes (ADP-131)                                         | Event storming workshop output beyond the written events                                             |
| ADP-2 Accounts and access                            | Sign-up (email, Google, role), login and logout, account edit and delete (back), admin area guard, admin validation of artisans | Account edit front (PR front #14)                                                                                     | -                                                                                                    |
| ADP-3 Artisan profile                                | Profile creation (back and front)                                                                                               | Edit (ADP-136), validation status (ADP-141), services (ADP-138, 139), service area (ADP-146 to 149), photos (ADP-145) | Rates (ADP-137, 140), documents (ADP-117), front validation status (ADP-142), front photos (ADP-144) |
| ADP-5 Artisan search                                 | Back: public search and artisan page                                                                                            | Front search page, filters, public profile (ADP-156 to 158)                                                           | Map, geolocation (ADP-56, 57, 59)                                                                    |
| ADP-6 Intervention request                           | Create draft, edit and delete a draft, send to several artisans, list (back and front)                                          | Artisan answer, client cancel, edit until accepted (back PR #24); front for these (ADP-172, 173)                      | Guided diagnostic (ADP-61, 67), photos (ADP-62)                                                      |
| ADP-7 Quotes                                         | -                                                                                                                               | Back quote routes (ADP-160 to 163)                                                                                    | Front quotes (ADP-169 to 171), PDF, signature, expiry                                                |
| ADP-8 Planning                                       | Table for weekly availabilities                                                                                                 | -                                                                                                                     | ADP-32, 81 to 87 (back ADP-174, 176, front ADP-175, 177)                                             |
| ADP-9 Intervention tracking                          | -                                                                                                                               | -                                                                                                                     | ADP-88 to 92 (ADP-178, 179)                                                                          |
| ADP-10 Payment, ADP-11 Reviews, ADP-13 Notifications | -                                                                                                                               | -                                                                                                                     | All stories                                                                                          |
| ADP-152 Design                                       | Landing page                                                                                                                    | -                                                                                                                     | -                                                                                                    |

Epics ADP-4 (moderation) and ADP-12 (urgency) are cancelled.

## Open pull requests

| Repo   | PR      | Content                                                                           | Author         | Suggested reviewer |
| ------ | ------- | --------------------------------------------------------------------------------- | -------------- | ------------------ |
| api    | #24     | Artisan answers, client cancel, edit until accepted (ADP-165 to 167)              | hlaclau        | nicolascarbo       |
| api    | #23     | PUT /api/artisans/me (ADP-136)                                                    | nicolascarbo   | hlaclau            |
| api    | #22     | GET /api/artisans/me (ADP-141)                                                    | nicolascarbo   | hlaclau            |
| api    | docs PR | Domain model, architecture, status, quickstart, full stack compose (ADP-128, 168) | hlaclau        | nicolascarbo       |
| client | #14     | Account edit                                                                      | benedict123451 | sarahkenne         |
| client | #18     | Routes doc, env example, quickstart (ADP-131, 168)                                | hlaclau        | nicolascarbo       |

Other agents may open further PRs (quotes, artisan search UI, interventions inbox); check `gh pr list` in both repos.

## How to run

Needs [mise](https://mise.jdx.dev) and Docker. See the README quickstart of each repo.

```sh
# API (this repo)
mise install && mise run install && cp .env.example .env   # set BETTER_AUTH_SECRET
mise run services && mise run db:migrate && mise run dev    # http://localhost:3000, /docs, /health
mise run db:seed:admin                                      # optional, needs ADMIN_EMAIL and ADMIN_PASSWORD in .env

# Client (artisan-direct-client)
cp .env.example .env && mise run install && mise run dev    # http://localhost:5173
```

Everything in containers (repos side by side): `docker compose -f docker-compose.full.yml up --build`, web on http://localhost:5173, API on http://localhost:3000.

`TRUSTED_ORIGIN` (API) must equal the web origin and `VITE_API_URL` (client) must be the API URL, otherwise CORS or cookies fail.
