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

For an existing local database, stop the Worker, back up local state and run `npm.cmd run db:migrate` before `npm.cmd run dev`. Stop with Ctrl+C.
Wrangler uses local storage in `.wrangler/` for local commands. No Cloudflare login is needed.

- API base http://127.0.0.1:8787/api/v1
- Health http://127.0.0.1:8787/api/v1/health
- Swagger UI http://127.0.0.1:8787/docs (loads assets from jsDelivr)
- OpenAPI http://127.0.0.1:8787/openapi.json

## Local credentials

Setup generates missing files and appends missing fixture password keys. It preserves existing values. Keep both files private and ignored by Git.

- `.dev.vars` stores JWT_SECRET. Restart Wrangler after rotating it to invalidate tokens.
- `.env.seed` uses the uppercase username followed by `_PASSWORD`. Use nonempty values up to 72 UTF-8 bytes. Run setup again before seeding older checkouts. Password changes in this file take effect on reseeding.

In Swagger, execute POST /auth/login with an active username and its local password. Paste the returned accessToken into **Authorize**. Tokens last one hour. Login returns the current role. GET /api/v1/auth/me returns the active profile. Protected requests check the database role and auth_version. Increment auth_version in the same update as a role change, password reset or deactivation. Legacy tokens work only at version zero.

ADMIN can perform all existing order operations. MANAGER can read, create, assign, confirm and cancel. COURIER can read assigned orders and start or complete their delivery. VIEWER can read all orders. Run the full Postman lifecycle with an ADMIN account on disposable data. It creates four orders and one user, deletes one of those orders and disables that user.

### Asynchronous CSV reports

ADMIN and MANAGER can POST /api/v1/reports with {} or optional filters such as {"dateFrom":"2026-01-01","dateTo":"2026-01-31","status":"CONFIRMED","courierId":6}. Date boundaries follow the orders API. An existing account ID can match historical assignments after role changes. The response is HTTP 202 with id and PENDING status.

Poll GET /api/v1/reports/{id}. ADMIN can access any report. MANAGER can access their own. Other owners' reports and expired jobs return 404. GET /api/v1/reports/{id}/download returns 409 until COMPLETED, including for FAILED jobs. The UTF-8 attachment includes headers even for zero orders. It captures matching rows during processing and survives later changes and deletions. Spreadsheet-sensitive values including phone numbers receive a leading apostrophe.

Cron runs every minute and claims up to five jobs per run. Each PROCESSING attempt has a two-minute lease and a unique token. Transient failures return to PENDING for at least one minute. After three attempts failures become PROCESSING_ERROR or LEASE_EXPIRED. More than 1,000 orders or 524,288 CSV bytes fails immediately with REPORT_TOO_LARGE. Narrow the filters and submit a new job. Terminal jobs become inaccessible after seven days. Each tick removes up to 100 expired jobs and their files.

Run `node scripts/verify-auth.mjs` to invoke the bundled scheduled handler on disposable D1, including concurrent runs, retries and cleanup. For manual testing on disposable fixtures use `npx --no-install wrangler dev --local --test-scheduled` and visit `/cdn-cgi/handler/scheduled` on the local Worker after submitting a job. Postman checks the immediate response and accepts a pending download until the next tick.

### Orders

Under `/api/v1`, POST /orders creates a CREATED order. GET /orders lists visible orders and GET /orders/{id} returns one. PATCH /orders/{id}/status accepts a status. The forward path is CREATED → CONFIRMED → IN_DELIVERY → DELIVERED. Any nonterminal order can move to CANCELLED. Invalid transitions return 409. Couriers receive 404 outside their assignments.

PATCH /api/v1/orders/{id}/assign accepts {"courierId":6} or {"courierId":null}. ADMIN and MANAGER can assign any active courier, reassign or clear during CREATED and CONFIRMED. An order needs a courier to enter IN_DELIVERY. Only an initial assignment is allowed for older unassigned deliveries in progress. Terminal orders reject assignment. Invalid courier or state returns 409.

Order responses include nullable courierId and courierUsername. Filter by exact courierId within the caller's existing visibility. ADMIN can permanently DELETE /api/v1/orders/{id} in any status. Success returns an empty 204 and repeated deletion returns 404. Generated IDs and numbers advance even after all orders are removed.

### User management

ADMIN can list, create and retrieve users under /api/v1/users. PATCH /{id} accepts username, fullName and role. Use /{id}/status for isActive and /{id}/password for password. Names are trimmed, with limits of 64 for username and 128 for fullName. Usernames are case-sensitive. New passwords require at least eight characters, including a non-space character, and at most 72 UTF-8 bytes.

MANAGER can only list available active couriers (no orders outside DELIVERED and CANCELLED). Results contain id, username and fullName. Both seeded couriers initially have open orders. List parameters include username (partial match), role, isActive, page, limit (1-100), sortBy and sortOrder.

Role changes, deactivation and password resets revoke tokens. The last active admin and couriers with open orders cannot be deactivated or moved to another role. Account edits retain order references.

## Local database

- `npm.cmd run db:migrate` applies pending migrations.
- `npm.cmd run db:seed` **deletes local reports, artifacts, orders and users**. Use only for disposable fixtures. The seed accepts no arguments and uses local D1 only. It preserves the allocation high-water mark.
- Fixtures include active admins Alice and Dana, managers Bob and Evan, couriers Faye and Glen, viewer Hana and disabled viewer `inactive`. Usernames are lowercase. The 50 orders span January 1 through February 19, 2026 UTC, ten per status, including one unassigned delivery in progress.
- `npm.cmd run db:reset` migrates and then reseeds. Run between QA suites when no requests are in flight. Existing tokens remain valid until expiration or secret rotation.

## Schema upgrades and verification

- `0002_roles_and_couriers.sql` defaults every existing user to VIEWER with authentication version zero. Existing orders have no assigned courier, including deliveries in progress.
- `0003_order_sequence.sql` reserves the maximum of existing IDs and canonical numeric order suffixes. The insert trigger advances the sequence atomically with creation. Apply 0005_sync_order_sequence.sql before activation to reconcile legacy edits while preserving higher reservations. Switch all writers to the persistent allocator before allowing deletion.
- `0004_reports.sql` separates job metadata from CSV bytes. The 512 KiB cap leaves room below the [D1 row limit of 2,000,000 bytes](https://developers.cloudflare.com/d1/platform/limits/). Expiration is seven days from terminal completion. The scheduled handler publishes the file and completion in a D1 transaction. Expiration cleanup cascades to the file.

Run `node scripts/verify-migrations.mjs` from the repository root with installed dependencies. It creates temporary local Wrangler projects, tests fresh and populated databases, exercises constraints and concurrent insertions, then removes its temporary directories. No local setup or reset is needed. Run `npm.cmd run typecheck` separately.

Run `node scripts/verify-auth.mjs` to build the Worker locally and check all four roles, user management, concurrent admin changes, courier visibility, token revocation, concurrent assignment and deactivation, deletion and parallel creation against disposable D1 data.

## Controlled deployment and account mapping

1. Before any authorized remote upgrade, confirm the database identity, migration history, recovery point and restore procedure. Pause writes. Record counts and check for conflicting numeric order suffixes or IDs outside the safe integer range. Resolve exceptions before rollout.
2. Apply only pending migrations. Never seed or reset hosted data. Compare IDs, order numbers, statuses, creators, timestamps and account integrity against the baseline. Check foreign keys and the sequence against both identifier sources.
3. Before enabling RBAC, review the real account list with the owner. Record an explicit approved mapping of verified user IDs to roles, including at least one named active administrator. Leave unmapped accounts at VIEWER. Never infer privileges from fixture names or account order.
4. In a controlled database session, update only approved accounts by verified ID and matching username. Require active status for the selected administrator. Increment auth_version on role changes and verify affected counts, resulting roles and administrator access. Block RBAC activation if any mapping differs or no approved active administrator is available.
5. Keep the existing JWT secret for compatibility. Unexpired legacy tokens work only at auth_version zero. Require fresh login for remapped accounts. Confirm frontend support for role restrictions, 401/403/404/409 responses, nullable couriers, assignment before dispatch, asynchronous downloads and the approved CORS origins.
6. With traffic paused, deploy the reviewed Worker with the verified DB binding and secret. The configured every-minute Cron activates with deployment. Confirm scheduled events arrive. Check health, docs, login, current profile, scoped lists and denials for each role. With approved QA records, check creation, assignment, delivery, report polling and CSV download. Verify cleanup and error metrics before reopening traffic.
7. On failure, pause traffic and Cron. Roll back only to a version compatible with RBAC and persistent IDs. Otherwise keep maintenance mode and roll forward. For data damage, preserve the failed state, obtain restore approval, recover to the recorded bookmark or import the verified export into a clean DB, reconcile subsequent writes and reserved IDs, then repeat integrity and smoke checks.

### Release gates

Before step 1, obtain owner approval for the maintenance window, account mapping, initial active ADMIN, legacy delivery assignments and recovery point. During the write freeze, take a protected remote D1 export including schema and data, record a Time Travel bookmark and verify restoration in isolation. Apply pending migrations in numeric order, 0001 only for fresh databases, then 0002 through 0005.

Verify CPU usage for bcrypt login, creation, password reset and a five-job report tick against the [Workers Free 10 ms CPU limit](https://developers.cloudflare.com/workers/platform/limits/). Local Node timings cannot certify hosted CPU. Confirm capacity or approve a different plan before release. Budget seven days of CSV files plus tables and indexes under the [D1 Free 500 MB database limit](https://developers.cloudflare.com/d1/platform/limits/). Monitor queue age, retries, database size and rows read and written. The per-file cap does not bound total storage.

## API conventions

Amounts are nonnegative integers in minor units (MDL, EUR, USD). Phones require a plus and 8-15 digits. Encode the plus as %2B in queries.
Date ranges include both endpoints. Use YYYY-MM-DD for whole UTC days or ISO timestamps with timezone. Customer names use substring matching (ASCII case insensitive). Phone and order number match exactly.
Lists default to page 1, limit 10 (maximum 100), newest first with ID as tie breaker.

Set ALLOWED_ORIGINS in wrangler.jsonc to comma-separated frontend origins. The defaults are http://localhost:5173 and https://delivery-frontend.andrei-vlah.workers.dev.
