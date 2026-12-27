# Architecture

> See also: [development.md](./development.md) · [api.md](./api.md) · [deployment.md](./deployment.md)

---

## System Overview

Aivon is a multi-tenant AI customer support platform with three distinct user-facing applications backed by a shared Convex serverless backend.

```mermaid
graph TB
    subgraph Customer["Customer's Website"]
        ES[embed.js script<br/>apps/embed]
        IFR[iframe]
        ES -->|injects| IFR
    end

    subgraph Widget["apps/widget :3001"]
        WP[Next.js Widget App]
        IFR -->|loads via ?organizationId| WP
    end

    subgraph Dashboard["apps/web :3000"]
        DA[Next.js Dashboard App]
    end

    subgraph Backend["packages/backend — Convex Cloud"]
        direction TB
        PUB[public/ functions<br/>no auth]
        PRI[private/ functions<br/>Clerk JWT]
        SYS[system/ functions<br/>internal]
        DB[(Convex Database)]
        FS[(File Storage)]
        AGT[@convex-dev/agent<br/>GPT-4o-mini]
        RAG[@convex-dev/rag<br/>text-embedding-3-small]
        HTTP[HTTP Router<br/>/clerk-webhook]
    end

    subgraph External["External Services"]
        CLERK[Clerk Auth]
        OPENAI[OpenAI API]
        AWS[AWS Secrets Manager]
        VAPI[Vapi Voice AI]
        SENTRY[Sentry]
    end

    WP -->|Convex queries/mutations/actions| PUB
    DA -->|Convex queries/mutations/actions| PRI
    PUB --> SYS
    PRI --> SYS
    SYS --> DB
    SYS --> FS
    SYS --> AGT
    AGT --> RAG
    AGT -->|gpt-4o-mini| OPENAI
    RAG -->|text-embedding-3-small| OPENAI
    SYS -->|upsert/fetch secrets| AWS
    DA -->|OAuth/JWT| CLERK
    CLERK -->|webhook| HTTP
    HTTP --> SYS
    WP -->|voice calls| VAPI
    DA -->|error tracking| SENTRY
```

---

## Application Boundaries

| Application | Auth Model | Data Access | Users |
|-------------|-----------|-------------|-------|
| `apps/web` | Clerk JWT (org-scoped) | `private/` Convex functions | Human operators |
| `apps/widget` | Contact session (24h, DB-stored) | `public/` Convex functions | End-users / customers |
| `apps/embed` | None (static script) | None directly | Website owners (include the script) |

---

## Data Flow

### Widget Conversation Flow

```mermaid
sequenceDiagram
    participant EC as embed.js
    participant WG as Widget App
    participant PB as public/ (Convex)
    participant SY as system/ (Convex)
    participant AI as GPT-4o-mini
    participant RG as RAG

    EC->>WG: Load iframe with ?organizationId=
    WG->>PB: public.contactSessions.create(name, email, orgId)
    PB-->>WG: contactSessionId (stored in localStorage)
    WG->>PB: public.conversations.create(orgId, contactSessionId)
    PB->>SY: supportAgent.createThread()
    PB->>PB: saveMessage (greeting from widgetSettings)
    PB-->>WG: conversationId

    WG->>PB: public.messages.create(prompt, threadId, contactSessionId)
    PB->>SY: Check subscription status
    alt subscription active
        PB->>AI: supportAgent.generateText(prompt, tools)
        AI->>RG: search(query) [searchTool]
        RG-->>AI: relevant documents
        AI-->>PB: response text
    else subscription inactive
        PB->>PB: saveMessage(prompt) only
    end
    PB-->>WG: (real-time via Convex subscription)
```

### Operator Dashboard Flow

```mermaid
sequenceDiagram
    participant OP as Operator Browser
    participant DA as Dashboard App
    participant PR as private/ (Convex)
    participant CL as Clerk

    OP->>DA: Navigate to /conversations
    DA->>CL: Verify JWT (middleware)
    CL-->>DA: identity + orgId
    DA->>PR: private.conversations.getMany(paginationOpts, status?)
    PR->>PR: Verify identity.orgId
    PR-->>DA: conversations + lastMessage + contactSession
    OP->>DA: Open conversation
    DA->>PR: private.messages.getMany(threadId, paginationOpts)
    OP->>DA: Send message
    DA->>PR: private.messages.create(prompt, conversationId)
    PR->>PR: Auto-escalate if status=unresolved
    PR->>PR: saveMessage (role: assistant, agentName: operator)
```

---

## Authentication / Authorization Flow

```mermaid
flowchart TD
    A[Request arrives] --> B{App?}
    B -->|apps/web| C[clerkMiddleware in middleware.ts]
    B -->|apps/widget| D[Contact session via contactSessionId param]
    C --> E{Public route?}
    E -->|yes: /sign-in, /sign-up| F[Allow]
    E -->|no| G[auth.protect — redirect to /sign-in if not authed]
    G --> H{Has orgId?}
    H -->|no| I[Redirect to /org-selection]
    H -->|yes| J[Allow — orgId passed in Clerk JWT]
    D --> K[DB lookup: contactSessions.expiresAt > now?]
    K -->|expired| L[Return UNAUTHORIZED]
    K -->|valid| M[Allow + auto-refresh if < 4h remaining]
    J --> N[private/ functions extract orgId from identity.orgId]
```

### Auth Layers

| Layer | Mechanism | Where enforced |
|-------|-----------|---------------|
| Dashboard auth | Clerk JWT (via `@clerk/nextjs`) | `apps/web/middleware.ts` |
| Recruiter Demo auth | Server-generated Clerk sign-in ticket (single-use) | `apps/web/app/api/auth/demo/route.ts` |
| Dashboard org enforcement | `identity.orgId` check in every `private/` handler | `convex/private/*.ts` |
| Demo data isolation | Scoped to Demo Org + read-only secret protection | `convex/private/demo.ts`, `convex/private/secrets.ts` |
| Widget session auth | `contactSessionId` + expiry check | `convex/public/*.ts` |
| Convex ↔ Clerk trust | JWT issued by Clerk domain, verified by Convex | `convex/auth.config.ts` |
| Webhook verification | Svix signature validation | `convex/http.ts` |

---

### Human Support Queue & Voice Callback Flow

```mermaid
sequenceDiagram
    participant WG as Widget (Customer)
    participant PB as public/queue (Convex)
    participant SY as system/queue (Convex)
    participant DA as Dashboard (Operator)
    participant VP as Vapi WebRTC

    WG->>PB: public.queue.join(conversationId, contactSessionId)
    PB->>SY: generateSummary(conversationId)
    PB->>SY: matchAndAssign(organizationId)
    alt Agent available immediately
        SY->>DA: Assign to Operator (status=accepted)
        SY-->>WG: Agent assigned!
        WG->>VP: Connect Vapi WebRTC Call
    else No agent available
        SY-->>WG: Queued (position=1, estWait=3min)
        WG->>WG: Continue AI Chat while waiting
        DA->>DA: Operator sets status=available
        DA->>SY: matchAndAssign(organizationId)
        SY-->>WG: Agent assigned! (via Convex real-time sub)
        WG->>VP: Connect Vapi WebRTC Call
    end
```

---

## Database / Storage Architecture

### Tables (defined in `convex/schema.ts`)

| Table | Key Fields | Indexes | Purpose |
|-------|-----------|---------|---------|
| `subscriptions` | `organizationId`, `status` | `by_organization_id` | Stripe/Clerk subscription status tracking |
| `widgetSettings` | `organizationId`, `greetMessage`, `defaultSuggestions`, `vapiSettings`, `voiceSettings` | `by_organization_id` | Customer widget customization & ElevenLabs voice overrides |
| `plugins` | `organizationId`, `service`, `secretName` | `by_organization_id`, `by_organization_id_and_service` | Third-party plugin pointers (Vapi, ElevenLabs) |
| `conversations` | `threadId`, `organizationId`, `contactSessionId`, `status`, `lastMessageText`, `lastMessageRole`, `lastMessageAt` | `by_organization_id`, `by_contact_session_id`, `by_thread_id`, `by_status_and_organization_id` | Chat conversation session tracking |
| `contactSessions` | `name`, `email`, `organizationId`, `expiresAt`, `metadata` | `by_organization_id`, `by_organization_id_and_email`, `by_expires_at` | Ephemeral 24h end-user visitor sessions |
| `supportQueue` | `organizationId`, `conversationId`, `contactSessionId`, `status`, `priority`, `position`, `assignedAgentId`, `aiSummary`, `isCallback` | `by_organization_id`, `by_organization_id_and_status`, `by_contact_session_id`, `by_conversation_id`, `by_assigned_agent` | Real-time human support escalation FIFO queue |
| `supportAgentAvailability` | `organizationId`, `agentId`, `agentName`, `status`, `currentConversationId`, `currentQueueEntryId`, `skills` | `by_organization_id`, `by_organization_id_and_status`, `by_agent_id`, `by_organization_id_and_agent_id` | Operator online/offline/busy presence tracking |
| `supportCalls` | `organizationId`, `queueEntryId`, `conversationId`, `contactSessionId`, `agentId`, `vapiCallId`, `status`, `startedAt`, `durationSeconds`, `controlUrl`, `listenUrl`, `assistantMuted`, `handoffState` | `by_organization_id`, `by_queue_entry_id`, `by_conversation_id`, `by_vapi_call_id` | WebRTC / Vapi voice call lifecycle & server-side live control |
| `evaluations` | `organizationId`, `conversationId`, `threadId`, `traceId`, `scores`, `judgeModel`, `rubricVersion`, `humanReviewStatus` | `by_organization_id`, `by_conversation_id`, `by_organization_id_and_status` | LLM-as-a-Judge quality & compliance scores |
| `customerMemories` | `organizationId`, `customerIdentifier`, `memoryType`, `key`, `content`, `confidence`, `status` | `by_organization_id`, `by_org_and_customer`, `by_org_and_type`, `by_expires_at` | Long-term episodic/semantic customer memory store |
| `semanticAnswerCache` | `organizationId`, `canonicalQuery`, `queryHash`, `response`, `evidenceIds`, `knowledgeVersion`, `expiresAt` | `by_organization_id`, `by_org_and_query_hash`, `by_org_and_expires` | Semantic retrieval & response cache (24h TTL) |
| `backgroundJobs` | `organizationId`, `jobType`, `status`, `priority`, `payload`, `idempotencyKey`, `attempts` | `by_organization_id`, `by_org_and_status`, `by_idempotency_key`, `by_status_and_scheduled` | Resilient async background task scheduling queue |
| `tenantRateLimits` | `organizationId`, `tier`, `tokensUsedThisMonth`, `monthlyTokenQuota`, `requestsThisMinute`, `concurrentOperationsActive` | `by_organization_id` | Tiered token quota and concurrency accounting |
| `keyedRateLimits` | `key`, `windowStart`, `count` | `by_key` | Distributed sliding-window rate limit counters |
| `orchestrationExecutions` | `organizationId`, `conversationId`, `threadId`, `idempotencyKey`, `channel`, `status`, `routingCategory`, `executionPlan` | `by_organization_id`, `by_conversation_id`, `by_idempotency_key`, `by_org_and_status` | Multi-agent execution persistence & trace records |
| `travelSessions` | `sessionToken`, `organizationId`, `status`, `extractedSlots`, `searchResults`, `selectedOption`, `confirmationRequired` | `by_organization_id`, `by_session_token`, `by_idempotency_token` | Voice travel booking workflow state machine |
| `travelBookings` | `organizationId`, `travelSessionId`, `bookingReference`, `transportMode`, `fare`, `status`, `idempotencyKey` | `by_organization_id`, `by_booking_reference`, `by_idempotency_key` | Confirmed travel tickets & booking records |
| `aiAuditEvents` | `organizationId`, `traceId`, `conversationId`, `channel`, `eventType`, `stage`, `status`, `latencyMs`, `timestamp` | `by_organization_id`, `by_conversation_id`, `by_trace_id`, `by_org_and_timestamp` | Centralized audit log capturing AI execution stages |
| `ragLineageRecords` | `organizationId`, `traceId`, `conversationId`, `channel`, `userQuery`, `retrievedEvidence`, `generatedResponse`, `model` | `by_organization_id`, `by_conversation_id`, `by_trace_id`, `by_org_and_timestamp` | Full RAG data lineage & source chunk attribution |
| `users` | `name` | (none) | Legacy dev stub for Sentry testing |

**Agent/RAG tables** are managed by `@convex-dev/agent` and `@convex-dev/rag` components — they exist in the Convex instance but are not in `schema.ts`.

### File Storage
- Files are stored in **Convex File Storage** (`ctx.storage.store()`)
- Metadata and vector embeddings are managed by `@convex-dev/rag`
- Files are namespace-isolated per `organizationId`
- Content hash deduplication prevents re-indexing identical files

### Secret Storage
- API keys (e.g., Vapi) are stored in **AWS Secrets Manager**
- Key format: `tenant/{organizationId}/{service}`
- A pointer (`secretName`) is stored in the `plugins` table
- The actual secret value never enters the Convex database

---

## External Integrations

| Service | Purpose | Integration Point |
|---------|---------|------------------|
| **Clerk** | Auth, org management, billing webhooks | `middleware.ts`, `auth.config.ts`, `http.ts` |
| **OpenAI** | Chat (gpt-4o-mini), embeddings (text-embedding-3-small), vision/PDF extraction | `system/ai/agents/`, `system/ai/rag.ts`, `lib/extractTextContent.ts` |
| **AWS Secrets Manager** | Secure storage of third-party API keys | `lib/secrets.ts`, `system/secrets.ts` |
| **Vapi** | Voice AI assistant (voice calls in widget) | `private/vapi.ts`, `public/secrets.ts`, widget `use-vapi.ts` |
| **Sentry** | Error tracking and monitoring | `instrumentation.ts`, `instrumentation-client.ts`, `next.config.mjs` |
| **Svix** | Webhook signature verification (Clerk webhooks) | `http.ts` |

---

## Async / Background Processing

Convex has no traditional background job queue. Async work is handled via:

1. **Convex Actions**: Functions that can call external APIs (OpenAI, Vapi, AWS). Used for AI generation, file processing, and secret management.
2. **`ctx.scheduler.runAfter(0, ...)`**: Used in `private/secrets.ts` to dispatch secret upsert as an internal action without blocking the mutation.
3. **Real-time subscriptions**: Convex automatically pushes DB changes to subscribed clients. No polling needed for message updates.

---

## Important Dependencies

| Package | Version | Role |
|---------|---------|------|
| `convex` | 1.25.4 | Backend runtime and client |
| `@convex-dev/agent` | 0.1.16 | AI agent framework |
| `@convex-dev/rag` | 0.3.3 | RAG (retrieval-augmented generation) |
| `@clerk/nextjs` | ^6 | Auth for dashboard |
| `@clerk/backend` | ^2 | Server-side Clerk (webhook + org management) |
| `@ai-sdk/openai` | ^1 | OpenAI API client (Vercel AI SDK) |
| `@aws-sdk/client-secrets-manager` | ^3 | AWS secrets |
| `@vapi-ai/server-sdk` | ^0.10 | Vapi server API |
| `@vapi-ai/web` | ^2 | Vapi browser SDK (widget) |
| `next` | ^15 | React framework |
| `jotai` | ^2 | Client-side state management |
| `turbo` | ^2 | Monorepo build orchestration |

---

## Multi-Agent Orchestration Layer

The orchestration layer decouples message routing from AI execution. It sits in `convex/system/ai/orchestration/` and is invoked by `public/messages.ts` before any AI capability runs.

```mermaid
flowchart TD
    M[Incoming User Message] --> R[ConversationRouter]
    R -->|support_inquiry| S[SupportAgentCapability]
    R -->|travel_inquiry| T[TravelAgentCapability]
    R -->|escalation_request| E[EscalationCapability]
    S --> P[OrchestrationPlanner]
    T --> P
    E --> P
    P --> X[PlanExecutor]
    X --> CR[CapabilityRegistry]
    CR --> S2[Execute Capability]
    S2 --> DB[(Convex DB — persist result)]
```

### Components

| Module | File | Responsibility |
|--------|------|----------------|
| `ConversationRouter` | `orchestration/router.ts` | Deterministic regex-based intent classification; zero LLM cost |
| `OrchestrationPlanner` | `orchestration/planner.ts` | Maps routing category to ordered `ExecutionPlan` steps |
| `CapabilityRegistry` | `orchestration/registry.ts` | Singleton registry; `getCapability(name)` returns `CapabilityDefinition` |
| `PlanExecutor` | `orchestration/executor.ts` | Runs plan steps sequentially; handles partial failures gracefully |
| `RoutingCategory` | `orchestration/types.ts` | Discriminated union of all intent types including `travel_inquiry` |

---

## Voice-First Travel Agent Data Flow

```mermaid
sequenceDiagram
    participant U as User (Browser)
    participant WS as Web Speech API
    participant TP as /travel page
    participant CV as public/travel (Convex)
    participant WF as TravelWorkflowManager
    participant NR as TravelNormalizer
    participant PR as DeterministicMockTravelProvider

    U->>TP: Press voice orb
    TP->>WS: SpeechRecognition.start()
    WS-->>TP: Spoken transcript
    TP->>CV: processTurn(spokenText, sessionToken)
    CV->>NR: extractAndMergeSlots(text, existingSlots)
    NR-->>CV: updatedSlots
    CV->>WF: processTurn(state, slots, text)
    alt All slots collected
        WF->>PR: search(origin, destination, date, mode)
        PR-->>WF: TravelOption[]
        WF-->>CV: {nextState: AWAITING_SELECTION, options}
    else Missing slot
        WF-->>CV: {nextState: CLARIFYING, spokenResponse}
    end
    CV-->>TP: TravelTurnResult
    TP->>WS: speechSynthesis.speak(spokenResponse)
    U-->>TP: "Choose the first one"
    TP->>CV: processTurn(..., AWAITING_SELECTION)
    CV->>WF: processTurn (option selection)
    WF-->>CV: {nextState: AWAITING_CONFIRMATION, confirmationRequired: true}
    U-->>TP: "Yes confirm booking"
    TP->>CV: processTurn(..., AWAITING_CONFIRMATION)
    CV->>PR: initiateBooking({confirmedByCustomer: true, idempotencyKey})
    PR-->>CV: {success: true, bookingReference}
    CV-->>TP: {nextState: BOOKED, bookingResult}
```



### Architectural for Queueing of Calls

```
                       CUSTOMER CHAT
                             │
                             ▼
                    apps/widget (:3001)
                             │
                             ▼
                      contactSessions
                             │
                             ▼
                       conversations
                             │
                             ▼
                         messages
                             │
                             ▼
                        supportAgent
                             │
               ┌─────────────┴─────────────┐
               ▼                           ▼
          RAG / Search           Escalation / Human Needed
               │                           │
               │                           ▼
               │                     supportQueue (FIFO + Priority)
               │                           │
               │                     system/queue.ts
               │                     (Atomic Agent Matcher)
               │                           │
               │                           ▼
               │                     Agent Reserved
               │                           │
               │                           ▼
               │                 Vapi WebRTC Voice Bridge
               │                           │
               │                           ▼
               │                    Operator Dashboard
               │                    apps/web (:3000/queue)
               │                           │
               └───────────────────────────┴─────► Zero-Explanation Context
```



## 3. Exact Integration Points

```mermaid
flowchart TD
    A[Customer In Chat / Escalation Tool] --> B{Agent Available?}
    B -->|Yes| C[Atomically Reserve Agent & Customer]
    B -->|No| D[Insert into supportQueue: status='waiting']
    D --> E[Customer Continues AI Chat with Live Queue Position]
    E --> F[Agent Changes Presence to 'available' / Frees Up]
    F --> G[Queue Matcher: Atomically Assign FIFO + Priority]
    G --> C
    C --> H[Generate AI Conversation Summary]
    H --> I[Trigger Vapi Call / Bridge to Specialist]
    I --> J[Live Voice Support]
    J --> K[Call Ended -> Persist Transcript -> Complete Queue Entry]
```


## 6. Queue State Machine

```
               ┌───────────────┐
               │    waiting    │ ◄─── (Customer joins queue / continues chat)
               └───────┬───────┘
                       │
         ┌─────────────┴─────────────┐
         ▼                           ▼
┌────────────────┐          ┌────────────────┐
│   cancelled    │          │    expired     │
└────────────────┘          └────────────────┘
         │
         ▼ (Agent match found)
┌────────────────┐
│    offered     │ ──── (Timeout / Reject) ───► [waiting] (Re-queued with original joinedAt)
└────────┬───────┘
         │ (Agent Accepts)
         ▼
┌────────────────┐
│    accepted    │
└────────┬───────┘
         │
         ▼
┌────────────────┐
│   connecting   │ ──── (Vapi WebRTC fails) ──► [failed] ──► [retry -> waiting]
└────────┬───────┘
         │
         ▼
┌────────────────┐
│   connected    │
└────────┬───────┘
         │ (Call Ends)
         ▼
┌────────────────┐
│   completed    │
└────────────────┘
```

---

## 7. Agent Assignment Algorithm (FIFO + Priority Atomic Reservation)

1. **Ordering Rule:** Order active queue entries by `priority` (`urgent` = 3, `high` = 2, `normal` = 1) descending, then `joinedAt` ascending (strict FIFO within priority tier).
2. **Atomic Reservation:**
   - Execute in a single Convex mutation transaction.
   - Query first available agent for `organizationId` with `status === "available"`.
   - Update `supportAgentAvailability.status` to `"busy"` / `"on_call"` with `currentQueueEntryId`.
   - Update `supportQueue.status` to `"offered"` (or `"accepted"`), assigning `assignedAgentId`.
   - Convex guarantees serializable ACID mutation execution — preventing two customers from reserving the same agent or two agents from picking the same customer.

---

## 8. Widget Session Security, RAG Conflict Resolution & Offline Recovery

### 8.1 Widget Session & Token Storage (`apps/widget`, `packages/backend/convex/lib/sessionToken.ts`)
- **Why not HttpOnly cookies:** The embedded widget runs inside a cross-origin iframe communicating directly with Convex via WebSockets, where third-party cookies are blocked in modern browsers.
- **Storage split:** Only the opaque `contactSessionId` is persisted in `localStorage` so anonymous sessions survive reload. The HMAC-SHA256 signed `sessionToken` (`ast_v1.*`) is stored **in browser memory only** (Jotai `atom`, never `localStorage`, `sessionStorage`, URLs, or logs).
- **Rotation & legacy purge:** On widget initialization (`WidgetLoadingScreen`), legacy persisted token keys are purged from `localStorage`. When `contactSessionId` validates against Convex, a fresh ephemeral signed token is issued into memory via `public.contactSessions.issueSignedToken`. On expiry/failure, both the ID and token are cleared.
- **Production secret guard:** `resolveSecret()` in `sessionToken.ts` throws in production (`NODE_ENV === "production"`) if neither `SESSION_HMAC_SECRET` nor `CLERK_SECRET_KEY` is configured.

### 8.2 RAG Document Conflict Detection & Resolution (`packages/backend/convex/system/ai/rag/conflictResolver.ts`)
- **Metadata propagation:** `private.files.addFile` accepts optional `version`, `effectiveDate`, `sourcePriority` (`official` | `internal` | `community`), and `documentStatus` (`active` | `superseded` | `archived` | `draft`), and `corpus.ts` preserves `entry.metadata`. Inline header tags (`[Version:]`, `[Effective:]`, `[Status:]`, `[Priority:]`) are also parsed.
- **Deterministic precedence hierarchy:**
  1. `active` status beats `superseded`, `archived`, and `draft`.
  2. Higher `sourcePriority` (`official` = 3 > `internal` = 2 > `community` = 1).
  3. Newer `effectiveDate` (ISO date).
  4. Higher numeric/semver `version`.
  5. Newer `updatedAt` timestamp.
- **Unresolved tie policy:** When two active documents at equal precedence present conflicting numeric claims (`currency`, `duration`, `percentage`) on the same topic, `detectAndResolveConflicts()` flags `hasUnresolvedConflict: true` and injects a `CRITICAL CONFLICT ALERT` instructing the LLM to disclose both conflicting sources, avoid silently picking one value, and offer human escalation.

### 8.3 Offline Experience & Reliable Message Delivery (`apps/widget/modules/widget/lib/message-delivery.ts`, `public/messages.ts`)
- **Draft & outbox persistence:** Unsent text drafts and outbox messages (never JWTs) are persisted per `(orgId, conversationId)` in `localStorage` and restored on reload/reopen.
- **Idempotency:** Each outgoing message generates a unique `idempotencyKey` (`msg_<timestamp>_<rand>`) passed to `public.messages.create` and checked against `orchestrationExecutions.by_idempotency_key` to prevent duplicate messages or LLM calls on retry.
- **Retry & backoff:** Transient network/provider failures (offline, timeout, 429, 5xx, OpenAI/Anthropic/Grok overload) retry automatically with exponential backoff + jitter (up to 3 attempts) and auto-flush on the browser `online` event.
- **Delivery status UI:** Distinct badges show `Sending…`, `Retrying (n/3)…`, `Sent`, and `Failed` (with manual `Retry` and `Dismiss` actions).
- **Provider fallback:** Unhandled orchestration/LLM provider errors return a safe fallback assistant message without losing user input.
