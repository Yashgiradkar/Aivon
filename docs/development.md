# Development Guide

> See also: [architecture.md](./architecture.md) · [api.md](./api.md)

---

## Prerequisites

| Tool | Required Version |
|------|-----------------|
| Node.js | >= 20 |
| pnpm | 10.4.1 (pinned via `packageManager`) |
| Convex CLI | Installed via `npx convex` |

---

## Installation & Setup

```bash
# Clone the repository
git clone <repo-url>
cd "Aivon - AI Customer Support"

# Install all dependencies (installs for all apps and packages)
pnpm install
```

### Environment Configuration

Each package/app has its own `.env.local` (gitignored). Create these files before running anything.

#### `packages/backend/.env.local`
```env
# Convex deployment (set automatically after first npx convex dev)
CONVEX_DEPLOYMENT=dev:<deployment-slug>
CONVEX_URL=https://<deployment-slug>.convex.cloud
CONVEX_SITE_URL=https://<deployment-slug>.convex.site

# Clerk
CLERK_JWT_ISSUER_DOMAIN=https://<your-clerk-domain>.clerk.accounts.dev
CLERK_SECRET_KEY=sk_test_...
CLERK_WEBHOOK_SECRET=whsec_...

# OpenAI
OPENAI_API_KEY=sk-proj-...

# AWS Secrets Manager (for Vapi API key storage)
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1
```

#### `apps/web/.env.local`
```env
NEXT_PUBLIC_CONVEX_URL=https://<deployment-slug>.convex.cloud

NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_SECRET_KEY=sk_test_...

NEXT_PUBLIC_CLERK_SIGNIN_URL=/sign-in
NEXT_PUBLIC_CLERK_SIGNUP_URL=/sign-up
NEXT_PUBLIC_CLERK_SIGNIN_FALLBACK_REDIRECT_URL=/
NEXT_PUBLIC_CLERK_SIGNUP_FALLBACK_REDIRECT_URL=/

# Optional: Sentry error tracking
SENTRY_AUTH_TOKEN=...
```

#### `apps/widget/.env.local`
```env
NEXT_PUBLIC_CONVEX_URL=https://<deployment-slug>.convex.cloud
```

#### `apps/embed/` (no `.env.local`)
Embed uses `VITE_WIDGET_URL` set in `apps/embed/config.ts`. For local dev, it defaults to `http://localhost:3001`.

---

## Running Locally

You need two terminal sessions for full local development:

### Terminal 1 — Backend (Convex)
```bash
# First-time setup (runs until Convex deployment is ready)
cd packages/backend
pnpm setup

# Subsequent runs
pnpm dev    # watches convex/ directory and hot-reloads
```

### Terminal 2 — Frontend Apps
```bash
# Run all apps concurrently (from root)
pnpm dev

# Or run individually:
cd apps/web && pnpm dev          # http://localhost:3000
cd apps/widget && pnpm dev       # http://localhost:3001 (Turbopack)
cd apps/embed && pnpm dev        # http://localhost:3002
```

The root `pnpm dev` runs all apps in parallel via Turborepo.

### Accessing the Apps

| URL | App |
|-----|-----|
| http://localhost:3000 | Operator dashboard (requires Clerk login + org) |
| http://localhost:3000/travel | Voice-first travel agent (public, no auth) |
| http://localhost:3001?organizationId=`<orgId>` | Widget (requires a valid org ID) |
| http://localhost:3002 | Embed script dev/demo page |

---

## Build

```bash
# Build all apps
pnpm build

# Build individual apps
cd apps/web && pnpm build
cd apps/widget && pnpm build
cd apps/embed && pnpm build
```

Outputs:
- `apps/web/.next/` — Next.js build
- `apps/widget/.next/` — Next.js build
- `apps/embed/dist/` — Vite bundle (the embeddable `widget.js`)

---

## Lint & Format

```bash
# Lint all packages
pnpm lint

# Lint with auto-fix
cd apps/web && pnpm lint:fix
cd apps/widget && pnpm lint:fix

# Format (Prettier)
pnpm format    # formats **/*.{ts,tsx,md}
```

---

## Type Checking

```bash
cd apps/web && pnpm typecheck
cd apps/widget && pnpm typecheck
```

---

## Testing

### Travel Agent Tests (normalizer + workflow)

```bash
# From repo root — runs both test files in sequence
pnpm test:travel

# Output:
# eval/tests/travelNormalizer.test.ts  — 7 test suites (slot extraction, location resolution,
#   relative date parsing, time windows, transport mode, confirmation intent, speech corrections)
# eval/tests/travelWorkflow.test.ts    — 5-turn canonical journey + 3 guardrail suites
#   (unconfirmed booking rejection, idempotency, cancellation & reset)
```

Tests run via `tsx` (no build step required). Both files exit with code 0 on full pass.

### Security Guardrail Tests

```bash
# Run security guardrail tests directly
npx tsx eval/tests/securityAndGuardrails.test.ts
```

### Type Checking

```bash
# Type-check individual apps
cd apps/web && pnpm typecheck
cd apps/widget && pnpm typecheck

# Type-check backend Convex functions
cd packages/backend && npx tsc --noEmit
```

---

## Code Organization

The monorepo is organized as a pnpm workspace + Turborepo:

```
/
├── apps/
│   ├── web/              # Operator dashboard + /travel voice agent
│   │   ├── app/
│   │   │   ├── (auth)/       # Clerk sign-in/sign-up
│   │   │   ├── (dashboard)/  # Protected routes (conversations, files, evaluations …)
│   │   │   └── (travel)/     # Public voice-first travel agent (/travel)
│   │   ├── components/   # App-level shared components (providers, etc.)
│   │   ├── hooks/        # App-level hooks
│   │   ├── lib/          # App-level utilities
│   │   ├── modules/      # Feature modules (domain-organized)
│   │   └── middleware.ts # Clerk auth + public route allowlist (/travel)
│   ├── widget/           # End-user chat widget
│   │   ├── app/          # Next.js App Router (single page)
│   │   ├── components/   # Widget-level components
│   │   ├── hooks/        # Widget-level hooks
│   │   └── modules/      # Widget feature modules
│   └── embed/            # Embeddable script (Vite + IIFE)
├── packages/
│   ├── backend/          # Convex backend
│   │   └── convex/
│   │       ├── public/       # Widget-facing functions
│   │       ├── private/      # Dashboard-facing functions
│   │       ├── system/ai/
│   │       │   ├── agents/         # supportAgent
│   │       │   ├── tools/          # search, escalate, resolve tools
│   │       │   ├── orchestration/  # router, planner, registry, executor
│   │       │   ├── travel/         # normalizer, workflow, provider, capability
│   │       │   ├── rag/            # bm25, fusion, queryRouter, corpus
│   │       │   ├── security/       # sanitizer, rateLimiter, guardrails
│   │       │   └── evaluation/     # LLM-as-a-Judge rubric & actions
│   │       └── schema.ts       # Single source of truth for all tables
│   ├── ui/               # Shared component library
│   ├── eslint-config/    # Shared ESLint config
│   ├── typescript-config/# Shared tsconfig
│   └── math/             # (placeholder/utility package)
├── eval/                 # Standalone test suites (tsx-executed)
│   └── tests/
│       ├── travelNormalizer.test.ts
│       ├── travelWorkflow.test.ts
│       └── securityAndGuardrails.test.ts
├── package.json          # Root scripts + packageManager (includes test:travel)
├── pnpm-workspace.yaml   # Workspace package paths
└── turbo.json            # Turborepo pipeline config
```

### Module Structure (Feature Modules)

Each feature module in `apps/web/modules/` or `apps/widget/modules/` follows:
```
modules/<feature>/
├── ui/
│   ├── views/     # Full-page view components
│   ├── components/# Reusable sub-components
│   └── layouts/   # Layout wrappers
├── constants.ts   # Feature constants
├── types.ts       # TypeScript types
├── atoms.ts       # Jotai state atoms (if any)
├── schemas.ts     # Zod validation schemas (if any)
└── hooks/         # Custom React hooks (if any)
```

---

## Coding Conventions

1. **File naming**: kebab-case for all files (`conversation-id-view.tsx`, `use-vapi.ts`).
2. **Component naming**: PascalCase exports (`ConversationIdView`, `DashboardSidebar`).
3. **`"use client"` directive**: Required for components using hooks, event handlers, or browser APIs.
4. **Server vs client**: Next.js pages are server components by default. Add `"use client"` only when needed.
5. **Convex hooks**: Use `useQuery` for real-time data, `useMutation` for writes, `useAction` for external API calls.
6. **State management**: Use `jotai` atoms for cross-component widget/dashboard state.
7. **Forms**: Use `react-hook-form` + `zod` + `@hookform/resolvers` for all forms.
8. **UI components**: Always use `@workspace/ui/components/*` — do not install shadcn directly in apps.

---

## Branch / PR Expectations

GitHub Actions CI (`.github/workflows/ci.yml`) runs on push and pull requests to `main` and `feature/*` branches:
- Dependency validation using `pnpm install --frozen-lockfile`
- Security vulnerability auditing using `pnpm audit`
- TypeScript type-checking across apps and Convex backend
- Monorepo test suite execution (`pnpm test` running 23 test suites)

---

## Testing & Quality Assurance

Aivon provides 23 automated, standalone test suites executed via `pnpm test` (using `tsx` with `node:assert/strict`):

```bash
# Run all 23 test suites
pnpm test

# Run security and guardrail tests
pnpm test:security

# Run travel agent normalizer and workflow tests
pnpm test:travel
```

Key test suites include:
- `eval/tests/securityAndGuardrails.test.ts` — Prompt injection, PII redaction, output safety
- `eval/tests/securityHardening.test.ts` — Authentication bounds, CSP, and permission controls
- `eval/tests/uploadAndIngestionSecurity.test.ts` — MIME spoofing, magic bytes, EICAR antivirus, decompression bombs
- `eval/tests/owaspSecurityAudit.test.ts` — OWASP GenAI Top 10, ASVS, and agent authorization
- `eval/tests/auditTrailAndDataLineage.test.ts` — Correlated trace IDs, RAG chunk attribution, voice lineage
- `eval/tests/applicationLimits.test.ts` — Operational boundaries, text limits, rate limit windows, upload budgets
- `eval/tests/incrementalRagPipeline.test.ts` — SHA-256 content hashing, structure chunking, cache preservation
- `eval/tests/rateLimiting.test.ts` — Tiered token quotas, concurrency admission, quota rollover
- `eval/tests/voiceAndElevenLabs.test.ts` — Speech formatting, ElevenLabs parameters, multilingual voice synthesis
- `eval/tests/queueWorkflow.test.ts` — FIFO priority matching, presence tracking, atomic reservation
- `eval/tests/travelNormalizer.test.ts` & `travelWorkflow.test.ts` — Voice slot extraction and booking state machines

---

## Debugging and Troubleshooting

### Convex functions not updating
- Ensure `cd packages/backend && pnpm dev` is running
- Check the Convex dashboard at https://dashboard.convex.dev for deployment logs

### Widget not loading
- Verify `NEXT_PUBLIC_CONVEX_URL` is set in `apps/widget/.env.local`
- Verify the `organizationId` query param is a valid Clerk organization ID
- Check browser console for `Echo Widget: data-organization-id attribute is required`

### AI not responding in widget
- Check that the organization has an active subscription (`subscriptions` table in Convex dashboard)
- Verify `OPENAI_API_KEY` is set in `packages/backend/.env.local`

### Vapi integration not working
- Verify the org has a `plugins` record with `service: "vapi"` in Convex DB
- Check AWS Secrets Manager for the secret at `tenant/{orgId}/vapi`
- Verify `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_REGION` in backend env

### File upload failing
- Check subscription status is `active`
- Verify Convex deployment env vars (`cd packages/backend && npx convex env list`): `scanUploadForMalware` fails closed unless `MALWARE_SCANNER_URL` + `MALWARE_SCANNER_TOKEN` are set, or `TEST_MALWARE_SCANNER_MOCK=clean` is set for local dev (`npx convex env set TEST_MALWARE_SCANNER_MOCK clean`)
- Verify Convex file storage is enabled
- Supported extensions: `.pdf`, `.txt`, `.csv`, `.tsv`, `.json`, `.md`, `.markdown`, `.png`, `.jpg`, `.jpeg`, `.webp`

### Auth redirect loop
- Ensure `CLERK_JWT_ISSUER_DOMAIN` matches the Clerk application's JWT template domain
- In Convex Dashboard, set `CLERK_JWT_ISSUER_DOMAIN` environment variable

---

## Development Workflow

1. Start Convex dev server (`cd packages/backend && pnpm dev`) — leave running.
2. Start apps (`pnpm dev` from root or individual `pnpm dev` in each app).
3. Make changes to Convex functions — they auto-deploy to your dev instance.
4. Make changes to frontend — hot module replacement handles it.
5. Schema changes: edit `convex/schema.ts`, Convex applies them automatically.
6. Type check before committing: `pnpm typecheck` in relevant apps.
7. Run travel agent tests: `pnpm test:travel` — must pass before merging travel-related changes.

---

## Troubleshooting (Extended)

### Travel agent voice not working
- Ensure browser supports Web Speech API (Chrome/Edge recommended; Firefox limited)
- Check that `/travel` is in the public route allowlist in `apps/web/middleware.ts`
- Verify `public/travel.ts` Convex functions are deployed (`pnpm dev` in `packages/backend`)

### Hybrid RAG returning poor results
- Verify BM25 corpus cache is populated: file uploads trigger `TenantBM25Cache.invalidate(orgId)`, followed by automatic rebuild on next query
- For exact-code queries (e.g. `WC-104`), router should classify as `"bm25"` — check `queryRouter.ts` patterns
- Dense search failing: verify `OPENAI_API_KEY` is valid (degraded-mode falls back to BM25 automatically)

### Orchestration not routing to travel capability
- Verify `TRAVEL_REGEX` in `orchestration/router.ts` covers the query terms
- Confirm `TravelAgentCapability` is registered in `CapabilityRegistry`
- Check `RoutingCategory` type includes `"travel_inquiry"` in `orchestration/types.ts`

### Travel booking failing / not confirming
- Booking requires explicit `confirmedByCustomer: true` in `initiateBooking` — the workflow must be in `AWAITING_CONFIRMATION` state and user must confirm
- If state is stuck: check session state in `travelSessions` Convex table
- Duplicate booking attempts with same idempotency key return the original PNR (safe to retry)
