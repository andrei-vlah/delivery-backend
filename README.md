# Delivery Management System

QA backend using strict TypeScript, Hono, Cloudflare Workers, Wrangler, D1 (SQLite), bcrypt, JWT and OpenAPI 3.1.

## Hosted QA environment

- API https://delivery-backend.andrei-vlah.workers.dev/api/v1
- Swagger https://delivery-backend.andrei-vlah.workers.dev/docs

Use fictional data only. The deployed Worker uses delivery-db and a separate JWT_SECRET stored in Workers Secrets. Local setup generates independent passwords on each checkout. Local resets do not change hosted data.

## Start in Windows PowerShell

Use Node.js 26 LTS and npm (tested with npm 12). From the repository root on a fresh checkout run

```powershell
npm.cmd ci
npm.cmd run setup
npm.cmd run db:reset
npm.cmd run typecheck
npm.cmd run dev
```

For an existing database, run only `npm.cmd run dev`. Stop with Ctrl+C.
Wrangler uses local storage in `.wrangler/` for local commands. No Cloudflare login is needed.

- API base http://127.0.0.1:8787/api/v1
- Health http://127.0.0.1:8787/api/v1/health
- Swagger UI http://127.0.0.1:8787/docs (loads assets from jsDelivr)
- OpenAPI http://127.0.0.1:8787/openapi.json

## Local credentials

Setup generates missing files without overwriting existing ones. Keep both files private and ignored by Git.

- `.dev.vars` stores JWT_SECRET. Restart Wrangler after rotating it to invalidate tokens.
- `.env.seed` stores ALICE_PASSWORD and BOB_PASSWORD for active users `alice` and `bob`, plus INACTIVE_PASSWORD for `inactive`. Use nonempty values up to 72 UTF-8 bytes. Reseed after changing passwords.

In Swagger, execute POST /auth/login with an active username and its local password. Paste the returned accessToken into **Authorize**. Tokens last one hour. Both active accounts can read and change all orders.

## Local database

- `npm.cmd run db:migrate` applies pending migrations.
- `npm.cmd run db:seed` **replaces all local orders and users** with three accounts and 50 orders dated January 1 through February 19, 2026 UTC, ten per status.
- `npm.cmd run db:reset` migrates and then reseeds. Run between QA suites when no requests are in flight. Existing tokens remain valid until expiration or secret rotation.

## API conventions

Amounts are nonnegative integers in minor units (MDL, EUR, USD). Phones require a plus and 8-15 digits. Encode the plus as %2B in queries.
Date ranges include both endpoints. Use YYYY-MM-DD for whole UTC days or ISO timestamps with timezone. Customer names use substring matching (ASCII case insensitive). Phone and order number match exactly.
Lists default to page 1, limit 10 (maximum 100), newest first with ID as tie breaker.

Set ALLOWED_ORIGINS in wrangler.jsonc to comma-separated frontend origins. The defaults are http://localhost:5173 and https://delivery-frontend.andrei-vlah.workers.dev.
