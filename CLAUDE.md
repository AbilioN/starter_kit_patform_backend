# starter_kit_platform — agent notes

The customer platform: person accounts, the business directory, invitations,
and the signed tokens that let a person into a business's customer portal.
Read `README.md` for running, testing, configuration and the endpoint table.

## The contract comes first

`../docs/29-customer-portal-and-platform.md` is the build contract, shared with
three other projects built in parallel (the CRM in `starter_kit_backend`, the
web portal, the Flutter app). §2–4 and §7 are this repo's. **Paths, payloads,
error codes, token claims and lifetimes are fixed there; change the document
before changing the code**, and tell the other sides. Background and the
principles behind it: `../docs/27-contacts-deals-and-the-platform.md` §2, §5.

The principles that shape every change here:

1. **No shared database.** The platform never touches a tenant database. Every
   write to a relationship goes through the CRM's API (`/api/platform/v1`).
2. **The CRM owns the relationship**; this repo stores only the account, the
   directory (`businesses`, written from `profile.published` alone), the link
   level that decides whether a portal token may be minted, invitations and
   webhook dedupe rows.
3. **No passwords cross.** Trust is RS256 JWTs verified offline against each
   side's JWKS.
4. **Every write to the CRM carries an `Idempotency-Key`**, deterministic when
   the operation is (`link.<invitation>.<account>`), and a client's key is
   namespaced by account (`<account>.<key>`) so two people never share an
   answer.

## Architecture

`src/domain` (pure rules) ← `src/application` (use cases, one file per area,
plain functions taking an `AppContext`) ← `src/http` (Fastify routes: parse
with Zod, call a use case, return) and `src/infrastructure` (Drizzle, keys,
CRM client, mail). `src/container.ts` is the only place that builds concrete
classes; the tests swap the mailer, the key, the password cost and the undici
dispatcher there. No framework beyond Fastify; keep it that way.

Conventions:
- Errors: throw `AppError(status, code, message)`; it leaves as
  `{ message, code }`. Validation: `parse(schema, value)` in `src/http/validation.ts`
  (422 `validation_failed` with `errors`).
- Everything in English: code, comments, strings, logs, docs. E-mail copy lives
  in `src/infrastructure/mail/messages.ts` for en/pt/es/fr; Portuguese is
  **European** Portuguese (`palavra-passe`, `ligação`, `enviou-lhe`), like the
  backend's `lang/pt`.
- Imports use `.js` extensions (NodeNext ESM).
- Schema changes: edit `schema.ts`, `npm run db:generate -- --name <what>`,
  commit the SQL. Never hand-edit an applied migration.

## Gotchas

- **Never forward a CRM 401/403 to a client.** Clients treat 401 as "refresh,
  then sign out". A CRM refusal of the platform's own token is a platform
  fault and becomes 502 `crm_rejected` (`CrmClient.translate`).
- **`body_sha256` is over the exact bytes.** Outgoing: the body is serialised
  once and those bytes are both hashed and sent. Incoming webhooks: the route
  replaces the JSON parser with a raw-buffer one in its own scope and parses
  only after the token checks. Never re-serialise before hashing.
- **Webhook dedupe and effect share one transaction**, so a failed effect
  (e.g. the invitation e-mail could not be sent) rolls the dedupe row back and
  the CRM's retry is processed. A 4xx tells the CRM to stop retrying; use it
  only for events that can never succeed (unknown type, malformed data,
  unknown account).
- **Refresh tokens: reusing a rotated one revokes the chain**, and that
  includes two concurrent refreshes with the same token. Clients must keep a
  single in-flight refresh.
- **A wrong e-mail code must stay counted.** `consumeCode` commits the attempt
  in its own transaction and reports `matched: false`; throwing inside it would
  roll the counter back and make the five-attempt limit useless.
- **`profile.published` carries an ordering guard** (`businesses.updated_at` =
  the event's `occurred_at`); a late retry of an older profile is a no-op.
  Link events have no such guard: they apply in arrival order.
- **Server calls go to `CRM_DEFAULT_BASE_URL` (internal)**; clients are told
  the public address (`businesses.crm_base_url`, else `CRM_PUBLIC_BASE_URL`).
  Inside Docker `localhost:8006` is not the CRM.
- **Invitation tokens are bearer secrets in URLs**: `src/logger.ts` redacts
  them from request logs. Keep any new route that takes a secret in the path
  covered.
- The API container bind-mounts the source and keeps its own `node_modules`
  in an anonymous volume: after a dependency change,
  `docker compose up -d --build -V platform-api`.
- Tests share one PostgreSQL (`platform-db-test`, tmpfs) and run files one at
  a time (`fileParallelism: false`); each test truncates the tables.
- `keys/platform.pem` is git-ignored and must persist: a new key means a new
  `kid`, and the CRM refetches the JWKS once on an unknown `kid`.
