# AGENTS.md

> Backend engineering rules for AI coding agents. Keep changes minimal, verifiable, and aligned with existing project conventions.

## 0. Required Session Setup

At the start of every session that works in this project, open and read the full [Ponytail skill](.agents/skills/ponytail/SKILL.md) before planning or editing. Apply it throughout the session while following this project's engineering, security, and testing rules.

At the start of each session, also read the full [Verification Before Completion skill](.agents/skills/verification-before-completion/SKILL.md). Before reporting a code change as complete, run the relevant checks after the final edit and inspect their results. Report any checks that failed or could not be run.

At the start of each session, also read the full [Systematic Debugging skill](.agents/skills/systematic-debugging/SKILL.md). Apply it when investigating a bug, an unexpected failure, or a failing test with an unclear cause. Gather evidence and identify the root cause before proposing a fix.

## 1. Tech Stack & Project Map
- **Language / Runtime:** `Node.js >= 20` (CommonJS, JavaScript)
- **Framework:** `None — Node.js built-in http server + vanilla HTML/CSS/JS frontend (public/)`
- **Database / ORM:** `None — local JSON file persistence (.data/runs.json, .data/improvement-sessions.json) via persistence.js (atomic writes + corrupt file quarantine)`
- **Cache / Queue / Messaging:** `In-memory run/session state & SSE (Server-Sent Events) streams in server.js; child_process.spawn for CLI agent execution (Codex CLI & Antigravity CLI)`
- **Architecture Style:** `Single-service local-first monolith with flat root modules + static frontend in public/`
- **Folder Blueprint & Request Flow:**
  - Module / Feature folder layout: `Root CommonJS modules (server.js, workflow.js, persistence.js, attachments.js); static UI in public/ (index.html, app.js, styles.css, picker.css); role instructions/skills in .ai/roles/; tests in test/*.test.js; runtime data in .data/`
  - File naming convention: `lowercase.js for root modules; <name>.test.js for Node test runner suites in test/`
  - Layer dependency flow: `public/ (UI) -> server.js (HTTP/SSE transport, orchestration, CLI spawning) -> workflow.js (profiles, prompts, approvals), attachments.js (DOCX/PDF/XLS/XLSX to Markdown), persistence.js (atomic JSON I/O)`
  - Config / Env schema: `config.json (optional, falls back to config.example.json) + env vars: PORT, DATA_DIR, WORKFLOW_CONFIG_FILE, WORKFLOW_SKILLS_HOME, CODEX_HOME, TEST_SESSIONS`
  - Enums / Constants / Domain values: `profiles & instructions in workflow.js; ACTIVE_SESSION_STATUSES, ACTIVE_CYCLE_STATUSES, ACTIVE_STEP_STATUSES, SERVER_RESTART_ERROR, SESSION_RESTART_REASON in server.js; MAX_FILES, MAX_BYTES, MAX_MARKDOWN in attachments.js`
  - Central errors / Shared utilities / Logger: `sendJson(res, status, value) in server.js; loadJson / saveJsonAtomic in persistence.js; console (injectable via options.logger in persistence.js)`
  - Migrations: `N/A (JSON state with startup recovery in server.js)`

## 2. Commands & Verification
- **Run dev server:** `npm start` (or `node server.js`, listens on `http://127.0.0.1:4317` by default)
- **Build / Typecheck:** `npm run check` (`node --check server.js && node --check public/app.js`)
- **Lint / Format:** `N/A (no linter/formatter configured; use npm run check for syntax verification)`
- **Run all unit tests:** `npm test` (`node --test`)
- **Run single test file / case:** `node --test test/<file>.test.js` (or `node --test --test-name-pattern="<pattern>"`)
- **Run integration tests:** `npm test` (includes server endpoint & persistence integration tests in `test/suite.test.js`, `test/persistence.test.js`, `test/improvement.test.js`)
- **DB migrations (create / up / down):** `N/A (JSON file persistence)`
- **Codegen (OpenAPI / Proto / ORM / SQL):** `N/A`

> Rule: Never guess commands. If a command above is `[TBD]`, inspect the repository build config first before running anything.

## 3. Architecture & Layering Rules
- **Follow one consistent architecture & folder layout:** Place new code strictly according to the Architecture Style and Folder Blueprint above (if `[TBD]`, inspect and match the existing repo layout). Never mix architectural styles across features or invent unapproved top-level/ad-hoc folders (`helpers/`, `misc/`, `v2/`).
- **Respect strict layer & dependency direction:** Follow the project's defined dependency direction. Keep transport/HTTP parsing out of business logic, and keep persistence queries out of transport and business handlers—never bypass the repository/persistence layer.
- **Dependency hygiene (no cycles, deep imports, or ad-hoc wiring):**
  - **No circular or reverse dependencies:** Never create import cycles (`A <-> B`) between services or modules (extract shared contracts or orchestrate via a higher layer/event). Shared/core modules must never import from feature modules or transport layers.
  - **Respect module public boundaries:** Import another module only through its public interface/entrypoint—never deep-import into its private internal files or helpers.
  - **No ad-hoc client/service instantiation:** Never instantiate DB pools, cache/queue clients, or peer services (`new Client()`, `new Service()`) inside business functions; obtain them via the project's DI/constructor injection or composition root.
  - **Wrap external SDKs:** Never scatter raw third-party client imports (HTTP, payment, storage, mail SDKs) across business logic—route them through shared internal adapters/wrappers so timeouts, retries, and tracing stay consistent.
- **Cross-module & table ownership (A -> B isolation):**
  - Never query or mutate domain/table B directly from module/service A (no direct ORM model imports or raw DB queries against another domain's tables).
  - Cross-domain **writes** must go through the owning domain's service/use-case so invariants, soft-delete/tenant filters, and side effects are enforced.
  - Simple cross-domain **reads** must go through domain B's public read interface/repository; multi-table JOINs or reporting queries must live in a dedicated Query/Read Repository (never inline in services or controllers).
- **No raw DB entities at API boundaries:** Always map between persistence models and explicit request/response DTOs or schemas.
- **Lookup before writing & Single Source of Truth (SSOT):** Read existing definitions before referencing them—never guess internal function names, payload fields, or config keys.
- **No magic strings or numbers:** Never hardcode domain statuses, roles, permissions, event/queue names, cache keys, or thresholds (including in queries and tests). Always import from centralized enums/constants; if a value does not exist yet, define it there first.
- **Centralized config & Fail-fast:** Read env/settings through the validated config module (never scatter raw `process.env` / `os.Getenv` reads across business logic), and keep `.env.example` / config schemas in sync. Fail fast on missing config—never leave stubs, fake data, or silent fallbacks in production code.
- **Reuse existing shared modules:** Check existing logger, HTTP client, pagination, auth context, time/clock, and ID helpers before introducing new utilities.
- **Scope & dependency discipline:** Only modify files required by the task (no unrequested refactoring or reformatting of unrelated files). Do not add or upgrade third-party packages in dependency manifests without approval when stdlib or existing repo libraries suffice; remove dead code and update all call sites after renames.
- **Keep functions focused & avoid over-engineering (YAGNI):** Prefer early returns, shallow nesting, and explicit error paths. Do not introduce unnecessary interfaces, abstract classes, factories, or strategy patterns when only a single implementation exists—abstract only at external boundaries or when a second concrete variant is needed.

## 4. API Contracts, Validation & Error Handling
- **Validate at the boundary & prevent mass assignment:** Validate all external inputs (params, query, body, headers, webhook payloads) before business logic, and explicitly whitelist/pick allowed DTO fields when writing to DB—never spread raw request bodies directly into ORM models.
- **Consistent contracts:** Follow the project's standard response envelope, field naming convention (`snake_case` vs `camelCase`), and pagination pattern. Do not introduce silent breaking changes to public APIs or schemas.
- **Centralized & structured error handling:**
  - Always import and throw/return errors from the central error registry/definitions; never throw ad-hoc raw `Error("...")` strings or invent duplicate error codes. Add missing errors to the central registry first, then import them.
  - Map domain/application errors centrally to HTTP/RPC status codes.
  - Never swallow errors silently (`catch` blocks must log with context, handle safely, or rethrow/wrap—never return fake `null`/`[]` fallbacks on failure).
  - Never expose stack traces, raw SQL errors, or internal config details in client responses.
- **Sync API specs & generated code:** Update OpenAPI/Swagger/Proto definitions and regenerate clients/types whenever endpoints or schemas change. Never hand-edit generated files—modify the source schema/spec and re-run codegen.

## 5. Database, Transactions & Migrations
- **Transaction boundaries:** Keep DB transactions short and scoped at the service/use-case layer. **Never** call external HTTP APIs or slow I/O inside an open transaction.
- **Query safety:**
  - Prevent N+1 queries (batch or join intentionally).
  - Enforce explicit `limit`/pagination on list queries; avoid deep `OFFSET` pagination on large tables (prefer cursor/keyset pagination) and ensure appropriate DB indexes exist for new `WHERE`, `JOIN`, and `ORDER BY` predicates.
  - Apply soft-delete and tenant/ownership filters consistently where required.
- **Money, Time & Precision:**
  - Store and compute all timestamps in UTC (`timestamptz` / ISO-8601 UTC)—never rely on server local time.
  - Never use floating-point types for money or exact financial math; use `Decimal` or integer minor units.
- **Migration safety:**
  - **Never** edit or delete an already committed/applied migration file; always create a new forward migration.
  - Prefer backward-compatible, zero-downtime schema changes (e.g. add nullable/defaulted columns before backfilling and tightening constraints).

## 6. Concurrency, Caching, Idempotency & External Calls
- **Protect critical state transitions:** For payments, balances, inventory, webhooks, or state machines, prevent race conditions and duplicate processing using idempotency keys, unique DB constraints, or explicit locking (`SELECT ... FOR UPDATE` / optimistic version checks).
- **Cache safely:** Namespace cache keys with version and tenant/scope where applicable, always set explicit TTLs, and guard against stale reads or cache stampedes on hot keys.
- **Bounded memory, concurrency & async safety:** Stream or batch large datasets/files instead of loading unbounded results into memory; bound concurrent DB/external calls (avoid unbounded `Promise.all` or goroutines); never run blocking sync CPU/IO operations on async request threads.
- **Safe outbound calls:** Every external HTTP/gRPC/SDK call must have explicit timeouts and safe error handling; only retry idempotent operations.
- **Idempotent async jobs:** Background workers and queue consumers must tolerate duplicate deliveries and partial failures safely.

## 7. Security & Hard Guardrails
- **AuthN, AuthZ & Abuse Protection:** Never trust client-supplied **actor** identity or authorization fields (`actor_id`, `role`, `tenant_id`, `permissions`) from request bodies, query params, or unverified headers—always derive actor identity and permissions from the server-verified session or signed JWT auth context. Treat any client-supplied **target** ID (`:id`, `target_user_id` in admin/resource endpoints) strictly as untrusted input subject to resource-level authorization (ownership / RBAC / tenant isolation) to prevent IDOR. Enforce request/upload size limits and rate limiting on public or sensitive endpoints (auth, OTP, webhooks, exports).
- **Injection safety:** Always use parameterized queries / ORM bindings. Never concatenate untrusted input into SQL, shell commands, or file paths.
- **Data protection:** Never log passwords, tokens, API keys, session cookies, or unmasked PII.
- **Do NOT:**
  - Hardcode secrets or commit `.env` files.
  - Disable auth guards, validation, or TLS verification to debug or make tests pass.
  - Run destructive database commands (`DROP`, `TRUNCATE`, `reset`) outside isolated local/test environments.
  - Run git push, deploy scripts, or modify production/CI configs unless explicitly instructed.

## 8. Observability & Runtime Readiness
- Use the project's structured logger (no raw `console.log` / `print` in production code).
- Attach correlation fields (`request_id`, `trace_id`, and safe `user_id`/entity IDs) to logs and outbound request headers where supported.
- **Audit logging:** Record immutable audit logs (actor, action, target, timestamp, correlation ID) for sensitive state changes such as role/permission updates, financial actions, and deletions.
- **Health checks & graceful shutdown:** Expose health/readiness endpoints (verifying critical dependencies) and drain active requests/jobs gracefully on shutdown signals before closing DB/queue connections.

## 9. Testing & Done Criteria
- Add or update **unit tests** for business logic and edge cases, and **integration tests** for DB queries, migrations, auth checks, and critical endpoints.
- Keep unit tests deterministic and isolated: mock only external boundaries (third-party APIs, queues, clock)—never mock the business logic under test ("testing the mock") or rely on shared mutable seed state.
- Never skip, delete, or relax test assertions to hide a bug.
- **Before marking a task done:**
  1. Grep/verify all call sites if any symbol, enum, error, or API contract changed.
  2. Run lint/typecheck and relevant unit/integration tests *after* the final edit (plus codegen if schemas changed).
  3. Verify changed files contain no leftover debug logs, stubs/TODOs, or hardcoded secrets/magic values.
  4. Report the exact commands executed and their results.
