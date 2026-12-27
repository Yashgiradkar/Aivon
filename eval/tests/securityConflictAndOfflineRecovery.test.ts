import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createSignedSessionToken,
  verifySignedSessionToken,
} from "../../packages/backend/convex/lib/sessionToken";
import {
  compareDocumentPrecedence,
  detectAndResolveConflicts,
  extractGovernanceMetadata,
} from "../../packages/backend/convex/system/ai/rag/conflictResolver";
import {
  computeBackoffDelayMs,
  createIdempotencyKey,
  isRetryableDeliveryError,
  MAX_BACKOFF_MS,
} from "../../apps/widget/modules/widget/lib/message-delivery";

async function runTests(): Promise<void> {
  console.log("=== Running Security, RAG Conflict & Offline Recovery Tests ===");

  // -------------------------------------------------------------------------
  // 1. Widget Session & JWT Security
  // -------------------------------------------------------------------------
  console.log("\n[1] Widget Session & Token Security...");

  const widgetAtomsSrc = fs.readFileSync(
    path.resolve("apps/widget/modules/widget/atoms/widget-atoms.ts"),
    "utf8",
  );
  // Signed session token MUST be stored in memory (atom), NOT atomWithStorage/localStorage
  assert.ok(
    !widgetAtomsSrc.includes('atomWithStorage<string | null>(`${CONTACT_SESSION_KEY}_token_'),
    "Signed session token must NOT be persisted in localStorage via atomWithStorage",
  );
  assert.ok(
    widgetAtomsSrc.includes("return atom<string | null>(null);"),
    "Signed session token must live in in-memory Jotai atom only",
  );

  const testSecret = "unit-test-hmac-secret-32-chars-minimum";
  const validExp = Date.now() + 60_000;
  const token = await createSignedSessionToken(
    { sessionId: "sess_1", orgId: "org_a", exp: validExp },
    testSecret,
  );
  const verified = await verifySignedSessionToken(token, "org_a", testSecret);
  assert.equal(verified.valid, true);

  const expired = await createSignedSessionToken(
    { sessionId: "sess_1", orgId: "org_a", exp: Date.now() - 1000 },
    testSecret,
  );
  assert.equal((await verifySignedSessionToken(expired, "org_a", testSecret)).valid, false);
  assert.equal((await verifySignedSessionToken(token, "org_b", testSecret)).valid, false);
  console.log("   ✓ In-memory token storage, expiry, and org isolation verified");

  // -------------------------------------------------------------------------
  // 2. RAG Document Conflict Detection & Resolution
  // -------------------------------------------------------------------------
  console.log("\n[2] RAG Document Conflict Detection & Resolution...");

  const oldPolicyMeta = extractGovernanceMetadata(
    "[Version: 1.0] [Effective: 2024-01-01] [Status: superseded] Refund window is 14 days.",
  );
  assert.equal(oldPolicyMeta.status, "superseded");
  assert.equal(oldPolicyMeta.version, "1.0");
  assert.equal(oldPolicyMeta.effectiveDate, "2024-01-01");

  const newPolicyMeta = extractGovernanceMetadata(
    "[Version: 2.0] [Effective: 2026-01-01] [Status: active] [Priority: official] Refund window is 30 days.",
  );
  assert.equal(newPolicyMeta.status, "active");
  assert.equal(newPolicyMeta.sourcePriority, 3);

  const cmp = compareDocumentPrecedence(newPolicyMeta, oldPolicyMeta);
  assert.equal(cmp.winner, 1);

  // 2a. Resolved conflict (active/newer supersedes outdated)
  const resolved = detectAndResolveConflicts([
    {
      evidenceId: "EVD-1",
      sourceDoc: "refund_policy_2024.md",
      text: "[Version: 1.0] [Effective: 2024-01-01] [Status: superseded] Our refund window is 14 days from purchase.",
      score: 0.9,
    },
    {
      evidenceId: "EVD-2",
      sourceDoc: "refund_policy_2026.md",
      text: "[Version: 2.0] [Effective: 2026-01-01] [Status: active] [Priority: official] Our refund window is 30 days from purchase.",
      score: 0.85,
    },
  ]);
  assert.equal(resolved.hasConflicts, true);
  assert.equal(resolved.hasUnresolvedConflict, false);
  assert.equal(resolved.resolvedConflicts[0]?.winnerSourceDoc, "refund_policy_2026.md");
  assert.ok(resolved.supersededEvidenceIds.includes("EVD-1"));
  assert.ok(resolved.guidanceBlock.includes("DOCUMENT PRECEDENCE NOTICE"));
  console.log("   ✓ Superseded/outdated document conflict deterministically resolved");

  // 2b. Unresolved conflict (two active documents with equal precedence contradict)
  const unresolved = detectAndResolveConflicts([
    {
      evidenceId: "EVD-1",
      sourceDoc: "billing_faq_a.md",
      text: "The refund window for subscriptions is 14 days after billing.",
      score: 0.88,
      metadata: { status: "active", sourcePriority: 2, version: "1.0" },
    },
    {
      evidenceId: "EVD-2",
      sourceDoc: "billing_faq_b.md",
      text: "The refund window for subscriptions is 30 days after billing.",
      score: 0.87,
      metadata: { status: "active", sourcePriority: 2, version: "1.0" },
    },
  ]);
  assert.equal(unresolved.hasConflicts, true);
  assert.equal(unresolved.hasUnresolvedConflict, true);
  assert.equal(unresolved.unresolvedConflicts.length, 1);
  assert.ok(unresolved.guidanceBlock.includes("CRITICAL CONFLICT ALERT"));
  assert.ok(unresolved.guidanceBlock.includes("billing_faq_a.md"));
  assert.ok(unresolved.guidanceBlock.includes("billing_faq_b.md"));
  assert.ok(unresolved.guidanceBlock.includes("human support specialist"));
  console.log("   ✓ Unresolved conflict disclosed with citations & human escalation guidance");

  // 2c. No conflict when documents agree
  const agreed = detectAndResolveConflicts([
    {
      evidenceId: "EVD-1",
      sourceDoc: "doc_a.md",
      text: "Our standard plan pricing is $29 per month.",
      score: 0.9,
    },
    {
      evidenceId: "EVD-2",
      sourceDoc: "doc_b.md",
      text: "Monthly pricing for the standard plan is $29.",
      score: 0.8,
    },
  ]);
  assert.equal(agreed.hasConflicts, false);
  assert.equal(agreed.hasUnresolvedConflict, false);
  console.log("   ✓ Consistent documents produce zero false-positive conflicts");

  // -------------------------------------------------------------------------
  // 3. Offline Experience & API Failure Recovery
  // -------------------------------------------------------------------------
  console.log("\n[3] Offline Delivery, Backoff & Idempotency...");

  const k1 = createIdempotencyKey();
  const k2 = createIdempotencyKey();
  assert.ok(k1.startsWith("msg_"));
  assert.notEqual(k1, k2, "Idempotency keys must be unique");

  const d1 = computeBackoffDelayMs(1, 1000, 10000, 0);
  const d2 = computeBackoffDelayMs(2, 1000, 10000, 0);
  const d3 = computeBackoffDelayMs(3, 1000, 10000, 0);
  const d10 = computeBackoffDelayMs(10, 1000, MAX_BACKOFF_MS, 0);
  assert.equal(d1, 1000);
  assert.equal(d2, 2000);
  assert.equal(d3, 4000);
  assert.equal(d10, MAX_BACKOFF_MS);

  // Retryable provider/network failures
  assert.equal(isRetryableDeliveryError(new Error("Failed to fetch")), true);
  assert.equal(isRetryableDeliveryError(new Error("OpenAI 429 rate limit exceeded")), true);
  assert.equal(isRetryableDeliveryError(new Error("Anthropic API overloaded (529)")), true);
  assert.equal(isRetryableDeliveryError(new Error("Grok provider timeout")), true);
  assert.equal(isRetryableDeliveryError({ data: { code: "RATE_LIMITED", message: "Too fast" } }), true);

  // Non-retryable permanent errors
  assert.equal(isRetryableDeliveryError({ data: { code: "UNAUTHORIZED", message: "Invalid session" } }), false);
  assert.equal(isRetryableDeliveryError({ data: { code: "LIMIT_REACHED", message: "Limit reached" } }), false);
  assert.equal(isRetryableDeliveryError({ data: { code: "BAD_REQUEST", message: "Your message violates safety guidelines" } }), false);
  console.log("   ✓ Backoff, idempotency, and OpenAI/Anthropic/Grok error classification verified");

  console.log("\n✅ All Security, RAG Conflict & Offline Recovery Tests PASSED!\n");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
