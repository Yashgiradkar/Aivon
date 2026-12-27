/**
 * Offline Draft Persistence, Idempotency & Reliable Message Delivery Helpers
 *
 * SECURITY: Only non-sensitive unsent message drafts and local outbox entries
 * are stored in localStorage. Signed session tokens/JWTs are NEVER stored here.
 */

export type DeliveryStatus = "pending" | "retrying" | "sent" | "failed";

export interface OutboxMessage {
  id: string;
  idempotencyKey: string;
  text: string;
  createdAt: number;
  attempts: number;
  status: DeliveryStatus;
  lastError?: string;
}

export const MAX_DELIVERY_RETRIES = 3;
export const BASE_BACKOFF_MS = 1000;
export const MAX_BACKOFF_MS = 10000;

export function createIdempotencyKey(): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : Math.random().toString(36).slice(2, 12);
  return `msg_${Date.now()}_${rand}`;
}

export function computeBackoffDelayMs(
  attempt: number,
  baseMs = BASE_BACKOFF_MS,
  maxMs = MAX_BACKOFF_MS,
  jitterFactor = 0.2,
): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = exp * jitterFactor * (Math.random() - 0.5) * 2;
  return Math.max(200, Math.round(exp + jitter));
}

/**
 * Classifies whether an error from Convex, network fetch, or LLM providers
 * (OpenAI, Anthropic, Grok) is transient and safe to retry automatically.
 */
export function isRetryableDeliveryError(err: unknown): boolean {
  const errObj = err as { data?: { code?: string; message?: string }; message?: string } | null;
  const code = errObj?.data?.code?.toUpperCase() ?? "";
  const message = (errObj?.data?.message || errObj?.message || String(err ?? "")).toLowerCase();

  // Never retry auth, validation, moderation, or quota limit errors
  if (
    code === "UNAUTHORIZED" ||
    code === "LIMIT_REACHED" ||
    code === "QUOTA_EXHAUSTED" ||
    code === "BAD_REQUEST" ||
    message.includes("invalid session") ||
    message.includes("violates safety guidelines") ||
    message.includes("conversation resolved") ||
    message.includes("limit reached")
  ) {
    return false;
  }

  if (
    code === "RATE_LIMITED" ||
    message.includes("network") ||
    message.includes("failed to fetch") ||
    message.includes("offline") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("econnreset") ||
    message.includes("429") ||
    message.includes("502") ||
    message.includes("503") ||
    message.includes("504") ||
    message.includes("500") ||
    message.includes("overloaded") ||
    message.includes("openai") ||
    message.includes("anthropic") ||
    message.includes("grok") ||
    message.includes("temporarily unavailable") ||
    message.includes("disconnect")
  ) {
    return true;
  }

  return typeof navigator !== "undefined" && !navigator.onLine;
}

export function makeDraftStorageKey(orgId: string, conversationId: string): string {
  return `aivon_draft_${orgId}_${conversationId}`;
}

export function makeOutboxStorageKey(orgId: string, conversationId: string): string {
  return `aivon_outbox_${orgId}_${conversationId}`;
}

export function loadDraft(orgId: string | null, conversationId: string | null): string {
  if (!orgId || !conversationId || typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(makeDraftStorageKey(orgId, conversationId)) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(orgId: string | null, conversationId: string | null, text: string): void {
  if (!orgId || !conversationId || typeof window === "undefined") return;
  try {
    const key = makeDraftStorageKey(orgId, conversationId);
    if (!text) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, text.slice(0, 4000));
    }
  } catch {
    // Ignore storage quota errors in restricted iframes
  }
}

export function loadOutbox(orgId: string | null, conversationId: string | null): OutboxMessage[] {
  if (!orgId || !conversationId || typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(makeOutboxStorageKey(orgId, conversationId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OutboxMessage =>
        Boolean(item?.id && item?.idempotencyKey && typeof item?.text === "string"),
    );
  } catch {
    return [];
  }
}

export function saveOutbox(
  orgId: string | null,
  conversationId: string | null,
  items: OutboxMessage[],
): void {
  if (!orgId || !conversationId || typeof window === "undefined") return;
  try {
    const key = makeOutboxStorageKey(orgId, conversationId);
    const active = items.filter((m) => m.status !== "sent").slice(-20);
    if (active.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(active));
    }
  } catch {
    // Ignore storage errors
  }
}
