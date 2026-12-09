# AGENTS.md

> Frontend engineering rules for AI coding agents. Keep changes minimal, verifiable, and aligned with existing project conventions.

## 0. Required Session Setup

At the start of every session that works in this project, open and read the full [Ponytail skill](.agents/skills/ponytail/SKILL.md) before planning or editing. Apply it throughout the session while following this project's engineering, security, and testing rules.

At the start of each session, also read the full [Verification Before Completion skill](.agents/skills/verification-before-completion/SKILL.md). Before reporting a code change as complete, run the relevant checks after the final edit and inspect their results. Report any checks that failed or could not be run.

At the start of each session, also read the full [Systematic Debugging skill](.agents/skills/systematic-debugging/SKILL.md). Apply it when investigating a bug, an unexpected failure, or a failing test with an unclear cause. Gather evidence and identify the root cause before proposing a fix.

At the start of each session, also read the full [Frontend Design skill](.agents/skills/frontend-design/SKILL.md) and [Web Design Guidelines skill](.agents/skills/web-design-guidelines/SKILL.md). Use Frontend Design when designing or redesigning UI and Web Design Guidelines when reviewing UI changes. Follow the project's design system and accessibility rules in section 5.

## 1. Tech Stack & Project Map
<!-- Fill in once the tech stack and architecture are finalized -->
- **Framework / Rendering Model:** `[TBD — e.g. React/Vite SPA, Next.js SSR/RSC, Vue/Nuxt]`
- **Language / Type System:** `[TBD]`
- **State & Data Fetching:** `[TBD]`
- **Styling / Design System / UI Kit:** `[TBD]`
- **Forms / Validation / i18n:** `[TBD]`
- **Architecture Style:** `[TBD]`
- **Folder Blueprint & Dependency Flow:**
  - Feature / Module layout: `[TBD]`
  - File naming convention: `[TBD]`
  - Layer dependency flow: `[TBD]`
  - Config / Env schema: `[TBD]`
  - Enums / Constants / Routes / Copy (i18n): `[TBD]`
  - API client / Shared UI primitives / Error handling: `[TBD]`

## 2. Commands & Verification
<!-- Fill in exact commands from package.json / Makefile / etc. -->
- **Run dev server:** `[TBD]`
- **Build / Typecheck:** `[TBD]`
- **Lint / Format:** `[TBD]`
- **Run all unit / component tests:** `[TBD]`
- **Run single test file / case:** `[TBD]`
- **Run E2E tests:** `[TBD]`
- **Codegen (OpenAPI / GraphQL / Routes / i18n):** `[TBD]`

> Rule: Never guess commands. If a command above is `[TBD]`, inspect the repository build config first before running anything.

## 3. Architecture, Module Boundaries & State Rules
- **Follow one consistent architecture & folder layout:** Place new code strictly according to the Architecture Style and Folder Blueprint above (if `[TBD]`, inspect and match the existing repo layout). Never mix architectural styles across features or invent unapproved top-level/ad-hoc folders (`helpers/`, `misc/`, `v2/`).
- **Respect strict layer boundaries (no God components):** Keep raw HTTP calls, DTO mapping, and complex domain logic out of presentational UI components; extract state/fetching into hooks/composables and API services, and keep DOM/UI state out of API and domain modules.
- **Dependency hygiene (no cycles, deep imports, or ad-hoc wiring):**
  - **No circular or reverse dependencies:** Never create import cycles (`A <-> B`) between features or modules. Shared/UI-primitive modules must never import from feature modules.
  - **Cross-feature isolation & public boundaries:** Import from another feature only through its public entrypoint/index—never deep-import into or mutate another feature's private components, hooks, or stores directly.
  - **Wrap external SDKs & API clients:** Never scatter raw `fetch`, `axios`, or third-party client imports across components—route requests through the shared API client/adapters so auth headers, token refresh, 401/403 handling, base URLs, and error normalization stay consistent.
- **Lookup before writing & Single Source of Truth (SSOT):** Read existing components, hooks, types, routes, enums, and design tokens before referencing them—never guess internal symbol names or API response fields.
- **No magic strings or numbers:** Never hardcode API endpoint paths, route URLs, domain status strings, permissions, or raw design values (hex colors, arbitrary spacing, `z-index`) when centralized constants, enums, i18n keys, or design tokens exist; define missing values in the central registry first.
- **Centralized config & Fail-fast:** Read public env/runtime settings through the validated config module (never scatter raw `process.env` / `import.meta.env` reads across components). Never leave stub/mock API data or silent fallbacks in production code.
- **Scope, reuse & YAGNI:** Only modify files required by the task (no unrequested refactoring of unrelated files). Reuse existing UI primitives and utilities, and do not add or upgrade third-party packages in `package.json` without approval when existing repo libraries or platform APIs suffice; do not invent premature abstractions/wrappers when a single concrete use exists; clean up dead code and update all call sites after renames.

## 4. API Integration, State Management & Error Handling
- **Use the right state boundary:** Keep server-fetched data in the designated server-state/cache layer rather than duplicating it into global client stores. Derive computed values during render—never copy props into mutable local state or store derived values synced via reactive effects/watchers. Use URL search/route params for shareable filters, tabs, and pagination.
- **Shared/generated contracts & boundary validation:** Use generated or centrally shared API types/schemas—never hand-duplicate backend DTOs, and never hand-edit generated files (modify the source schema and re-run codegen). Validate form inputs, URL params, and external data (e.g. `localStorage`, `postMessage`, query strings) at the boundary before use.
- **Mandatory UI states & race-condition safety:**
  - Every async view or mutation must explicitly handle **loading**, **empty**, **error** (with retry/recovery), and **submitting/pending** states.
  - Prevent double-submissions on forms/action buttons while a request is in flight.
  - Guard rapid search/filter/navigation updates against out-of-order responses using request cancellation (`AbortController`) or query key/staleness handling.
- **Structured error handling:** Catch and surface errors through the central error mapper and user-friendly feedback (inline error / toast / error boundary). Never swallow errors silently or expose raw stack traces/internal details in the UI.

## 5. Design System, Styling & Accessibility (a11y)
- **Design system & UI kit consistency:** Always use the project's configured UI library / Design System components (e.g. `Button`, `Input`, `Select`, `Table`, `Modal`, `Form`) and theme tokens. Never fall back to raw HTML form/table controls when the UI kit provides them, never invent custom color palettes, typography, shadows, or ad-hoc styles outside the design spec/tokens, and never override styles with `!important` hacks.
- **Responsive & overflow resilience:** Ensure layouts adapt cleanly across mobile and desktop viewports with no horizontal overflow, clipped controls, or broken layout on long text/empty values.
- **Semantic HTML & keyboard accessibility:**
  - For custom layout/interactive wrappers, use semantic elements (`<button>`, `<a>`, `<label>`, landmarks) instead of clickable `<div>`/`<span>`.
  - Ensure full keyboard operability, visible focus rings, proper `<label>`/`aria-*` attributes, and focus/Escape handling on modals, drawers, and popovers.

## 6. Performance & Asset Discipline
- **Render, effect & cleanup discipline:** Avoid unnecessary reactive effects/watchers, unstable object/callback references in hot lists, or state placement that re-renders entire pages on local input changes. Always clean up timers, event listeners, and subscriptions on unmount to prevent memory leaks.
- **Bundle & code splitting:** Lazy-load heavy routes, modals, charts, and rich editors; avoid full-library barrel imports that defeat tree-shaking.
- **Large lists, media & CLS prevention:** Paginate or virtualize large lists/tables; optimize images/media and reserve layout space (explicit dimensions/aspect ratios or matched loading skeletons) to prevent Cumulative Layout Shift (CLS).

## 7. Security, Type Safety & Hard Guardrails
- **Strict type safety:** Never bypass type checking using `any`, unsafe double-casts, `@ts-ignore`/`@ts-expect-error`, or lint-disable comments to make builds pass—fix the underlying types.
- **XSS & URL safety:** Never render unsanitized HTML (`innerHTML`, `dangerouslySetInnerHTML`, `v-html`) or pass unvalidated external strings into `href`/`src`/redirect targets.
- **Never trust client-side auth/identity state:** Never store or trust `userId`, `role`, `isAdmin`, or `permissions` in `localStorage`, `sessionStorage`, client state, or URL params to validate users or authorize requests (all client storage is user-modifiable). Always obtain authenticated user state from the server auth/session endpoint or approved token mechanism, treat UI permission checks as UX only, enforce route guards, and handle `401`/`403` responses cleanly.
- **Secret boundaries:** Never place private API keys or secrets in client-exposed env vars (`VITE_*`, `NEXT_PUBLIC_*`, etc.) or hardcode credentials; store auth tokens only via the project's approved mechanism.
- **Do NOT:**
  - Commit `.env` files with real credentials or hardcode mock auth bypasses.
  - Run git push, deploy scripts, or modify production/CI configs unless explicitly instructed.

## 8. Observability & Runtime Readiness
- Remove leftover debug `console.log` statements; use the project's configured telemetry/error-reporting wrapper for unexpected client failures.
- Wrap major route segments/widgets with Error Boundaries / fallback UI so isolated rendering failures do not crash the entire application.

## 9. Testing & Done Criteria
- Add or update **unit tests** for pure state/formatting helpers and **component/integration tests** for user-facing behavior (states, form validation, auth/error paths), plus **E2E tests** for critical user flows.
- Test user-observable behavior (accessible roles, labels, visible text, interactions), not internal state or private implementation details; mock at the network/API client boundary rather than mocking the component logic under test.
- Never skip, delete, or relax assertions to hide a bug.
- **Before marking a task done:**
  1. Grep/verify all call sites if any shared component, prop, hook/composable, route, enum, or API type changed.
  2. Run lint, typecheck, build, and relevant tests *after* the final edit (plus codegen if schemas changed).
  3. Verify changed files contain no leftover `console.log`, stubs/TODOs, `any`/suppression comments, or hardcoded endpoints/tokens.
  4. Report the exact commands executed and their results.
