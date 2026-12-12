# starter_kit_platform

The customer platform of the starter kit: where a person has an account before
they are anyone's customer, browses a directory of businesses, writes to one,
accepts an invitation, and gets the token that opens a business's customer
portal. Each business's CRM (`starter_kit_backend`) owns everything about the
relationship; this service owns only **who the person is** and the directory.

The contract this implements is `../docs/29-customer-portal-and-platform.md`
(§2–4, §7), with the background in `../docs/27-contacts-deals-and-the-platform.md`
§2 and §5.

Node 22.19+ · TypeScript (strict) · Fastify 5 · Zod 4 · Drizzle ORM + drizzle-kit ·
PostgreSQL 16 · `jose` (RS256, JWKS) · `argon2` (argon2id) · nodemailer · Vitest.

## Run

The backend stack must be up first: this compose file joins its network
(`starter_kit_backend_starter_kit_backend_network`, `external: true`).

```bash
cd ../starter_kit_backend && docker compose up -d   # once
cd ../starter_kit_platform
docker compose up -d --build
curl http://localhost:8010/health                     # {"ok":true}
```

| Service | Host | Inside the backend network |
|---|---|---|
| `platform-api` | http://localhost:8010 | http://platform-api:8010 |
| `platform-db` (dev data) | localhost:5433 | — |
| `platform-db-test` (Vitest, tmpfs) | localhost:5434 | — |
| `mailpit` | UI/API http://localhost:8025, SMTP 1025 | `mailpit:1025` |

On start the API container runs `npm run keys` (creates `keys/platform.pem` if
missing), `npm run db:migrate`, then `tsx watch`. The source is bind-mounted,
so **a saved file restarts the server; no rebuild**. The container runs as
the image's `node` user (uid 1000), which must be able to write `keys/` in
the bind-mounted folder. After changing
`package.json`, rebuild with fresh `node_modules`:
`docker compose up -d --build -V platform-api`.

### Demo customers

`docker compose exec platform-api npm run db:seed` creates three verified
accounts, password `password123` (refused when `NODE_ENV=production`):

| Account | What it is |
|---|---|
| `cliente@demo.test` (Ana) | a **client** of `tenant-a`: an event with its plan, guests, menu and payments |
| `interessado@demo.test` (Bruno) | **interested** in `tenant-b` (an inquiry sent) |
| `novo@demo.test` (Carla) | no business yet: the directory and an inquiry |

The CRM half is `php artisan portal:seed-demo` in `starter_kit_backend`
(contacts, the deal, the event, menus, charges, and the two businesses
published in the directory). The two share fixed ids (`src/cli/seed.ts`);
both are idempotent, and either may run first.

Without Docker (Postgres reachable on 5433):

```bash
npm install
npm run keys
DATABASE_URL=postgres://platform:platform@localhost:5433/platform \
  SMTP_HOST=localhost CRM_DEFAULT_BASE_URL=http://localhost:8006 \
  CRM_JWKS_URL=http://localhost:8006/api/platform/jwks.json npm run dev
```

## Test

```bash
docker compose up -d platform-db-test
npm test                                   # from the host (uses localhost:5434)
docker compose exec platform-api npm test  # or inside the container
npm run typecheck
```

The suite runs against a real PostgreSQL. The global setup drops and rebuilds
the schema from `drizzle/` (so the migrations are tested too), and refuses a
database whose name does not end in `_test`. The CRM and its JWKS are mocked
with undici's `MockAgent`, and e-mail goes to an in-memory mailer.

A manual smoke test of the real stack (register → code from Mailpit → verify):

```bash
curl -s -X POST localhost:8010/v1/auth/register -H 'content-type: application/json' \
  -d '{"name":"Rita","email":"rita@example.test","password":"correct horse","locale":"pt"}'
curl -s localhost:8025/api/v1/messages | jq -r '.messages[0].ID'   # then:
curl -s localhost:8025/api/v1/message/<ID> | jq -r .Text            # the 6-digit code
curl -s -X POST localhost:8010/v1/auth/verify -H 'content-type: application/json' \
  -d '{"email":"rita@example.test","code":"<code>"}'
```

Mailpit's text bodies use CRLF line endings: match the code with
`/^(\d{6})\s*$/m`, not `/^(\d{6})$/m`.

## Configuration

Every variable has a default for the local Docker stack (`src/config.ts`), so
no `.env` is needed. `.env.example` lists them all. Inside the container,
compose sets `DATABASE_URL`, `TEST_DATABASE_URL` and
`RATE_LIMIT_AUTH_PER_MINUTE` (120 locally, since every host request comes from
one Docker gateway address).

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8010` | |
| `DATABASE_URL` | `postgres://platform:platform@platform-db:5432/platform` | |
| `TEST_DATABASE_URL` | `postgres://platform:platform@localhost:5434/platform_test` | Vitest only |
| `PLATFORM_ISSUER` | `platform` | `iss` of every token signed here; `aud` of this API's own tokens |
| `PLATFORM_KEY_PATH` | `keys/platform.pem` | RSA-2048 private key (PKCS#8) |
| `CRM_ISSUER` | `crm` | `iss` expected on the CRM's webhook tokens; `aud` of tokens sent to it |
| `CRM_JWKS_URL` | `http://webserver/api/platform/jwks.json` | Cached 10 min; refetched once on an unknown `kid` |
| `CRM_DEFAULT_BASE_URL` | `http://webserver` | Internal CRM address for server calls. `{tenant}` is substituted if present; otherwise `?tenant=<subdomain>` is appended unless the host already starts with the subdomain |
| `CRM_PUBLIC_BASE_URL` | `http://localhost:8006` | Told to clients in `api_base_url`, until a profile's `crm_base_url` replaces it |
| `CRM_TIMEOUT_MS` | `10000` | |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASSWORD` | `mailpit` / `1025` / `false` / — / — | |
| `MAIL_FROM` | `Starter Kit <no-reply@platform.local>` | |
| `PORTAL_WEB_URL` | `http://localhost:3005` | Invitation links: `${PORTAL_WEB_URL}/invite/<token>` |
| `CORS_ORIGINS` | `http://localhost:3005` | Comma-separated; `*` allows any |
| `RATE_LIMIT_ENABLED` | `true` | |
| `RATE_LIMIT_AUTH_PER_MINUTE` | `10` | Per address on register/login/resend/forgot/reset; ×3 on verify/refresh |
| `TRUST_PROXY` | `false` | Set behind a reverse proxy so limits see the client |
| `LOG_LEVEL` | `info` | |

## Endpoints

All errors are `{ "message": "...", "code": "<snake_case>" }`; validation
failures add `errors: { field: [messages] }` with code `validation_failed`
(422). `Authorization: Bearer <access token>` unless marked public.

| Method and path | Answer | Error codes |
|---|---|---|
| `POST /v1/auth/register` (public) | 201 `{ account }` | 422 `email_taken`, `validation_failed`; 429 `too_many_requests` |
| `POST /v1/auth/verify` (public) | `{ access_token, refresh_token, expires_in, account }` | 422 `invalid_code` |
| `POST /v1/auth/resend` (public) | 204 always | |
| `POST /v1/auth/login` (public) | same as verify | 401 `invalid_credentials` |
| `POST /v1/auth/refresh` (public) | same as verify (a new pair) | 401 `invalid_refresh_token`, `refresh_token_reused` |
| `POST /v1/auth/logout` | 204 | |
| `POST /v1/auth/forgot` (public) | 204 always | |
| `POST /v1/auth/reset` (public) | 204 | 422 `invalid_code` |
| `GET /v1/me`, `PATCH /v1/me` | `{ id, name, email, email_verified, locale }` | |
| `GET /v1/directory?q=&kind=&page=` (public) | `{ data: [business], meta: { page, per_page: 20, total } }` | |
| `GET /v1/directory/{tenant}` (public) | business | 404 `business_not_found` |
| `POST /v1/directory/{tenant}/inquiries` | 201 `{ link }` | 403 `email_not_verified`; 404 `business_not_found`; CRM errors below |
| `GET /v1/businesses` | `[link]` | |
| `POST /v1/businesses/{tenant}/portal-token` | `{ token, expires_in, api_base_url, tenant }` | 403 `not_a_client` |
| `GET /v1/invitations/{token}` (public) | `{ business: { name, logo_url, primary_color }, email, name, expired, accepted }` | 404 `invitation_not_found` |
| `POST /v1/invitations/{token}/accept` | `{ link }` | 404 `invitation_not_found`; 409 `invitation_used`; 410 `invitation_expired`; CRM errors below |
| `POST /v1/crm/webhooks` (CRM server token) | `{ ok: true, duplicate }` | 401 `unauthenticated`, `invalid_token`, `token_expired`, `body_mismatch`, `wrong_tenant`; 422 `unknown_event_type`, `unknown_account`, `validation_failed`; 503 `crm_jwks_unavailable` |
| `GET /.well-known/jwks.json` (public) | `{ keys: [...] }` | |
| `GET /health` (public) | `{ ok: true }` | |

Any authenticated route: 401 `unauthenticated` (no token), `invalid_token`,
`token_expired`.

A **business** is `{ tenant, name, kind, description, city, logo_url, primary_color }`.
A **link** is `{ tenant, level, business, portal }`, `level` one of
`interested | client | ended`, `portal` = `{ api_base_url, tenant }` at
`client` and at `interested` (a prospect, who sees only proposals: docs/32
§5.1), never at `ended`.

**When the CRM answers badly** (inquiry, invitation accept): unreachable,
timeout, 408, 429 or 5xx → 502 `crm_unavailable`; 401/403 (the CRM refused the
platform's own token) → 502 `crm_rejected`, never a 401 to the client; 404 →
404 with the CRM's `code` (or `crm_not_found`); 409 → 409 with the CRM's
`code` (`contact_linked`, `account_linked`); 422 → 422 with the CRM's `code`
(or `crm_validation_failed`) and its `errors`; an unexpected 2xx body → 502
`crm_bad_response`.

## Layout

```
src/
  config.ts             environment → typed config (Zod), defaults = local stack
  container.ts          wires the concrete classes (the only place that knows them)
  app.ts                Fastify: CORS, rate limit, error mapping, route scopes
  server.ts             entry point
  logger.ts             pino; invitation tokens are redacted from logged URLs
  cli/                  keys.ts (npm run keys), migrate.ts (npm run db:migrate), seed.ts (npm run db:seed)
  domain/               account ids, locales, link levels, AppError
  application/          use cases: auth, sessions, email-codes, me, directory,
                        inquiries, links, invitations, webhooks
  infrastructure/
    db/                 Drizzle schema, pool, migrator
    keys/               own signing key + kid + JWKS; the CRM's remote JWKS cache
    crm/                server-to-server client (server tokens, error mapping)
    mail/               SMTP + in-memory mailers, the en/pt/es/fr messages
    tokens.ts           the four tokens of docs/29 §3.1
  http/                 routes, request schemas, auth preHandler, error handler
drizzle/                generated SQL migrations (drizzle-kit)
test/                   Vitest suites against platform-db-test
```

Schema change: edit `src/infrastructure/db/schema.ts`, then
`npm run db:generate -- --name <what>` and commit the new SQL in `drizzle/`.
