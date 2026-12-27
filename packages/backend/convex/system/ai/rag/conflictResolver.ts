/**
 * Deterministic RAG Document Conflict Detection & Resolution Engine
 *
 * Implements metadata-aware precedence rules to handle outdated, superseded,
 * and genuinely conflicting knowledge-base documents:
 *
 * 1. Hard Status Filter: Exclude `superseded`, `archived`, and `draft` documents
 *    from winning active conflicts (while preserving them for traceability).
 * 2. Authority / Source Priority: official (3) > internal (2) > community (1).
 * 3. Effective Date Precedence: newer ISO effectiveDate wins.
 * 4. Version Precedence: higher numeric/semver version wins.
 * 5. Updated Timestamp Precedence: newer updatedAt wins.
 * 6. Unresolved Tie Policy: NEVER silently pick one value when two active
 *    documents at equal precedence contradict each other. Disclose the conflict,
 *    cite both sources, avoid unsupported claims, and offer human escalation.
 */

export type DocumentLifecycleStatus = "active" | "superseded" | "archived" | "draft";

export type SourcePriorityLabel = "official" | "internal" | "community";

export interface DocumentGovernanceMetadata {
  version?: string; // e.g. "2.1", "v3"
  effectiveDate?: string; // ISO date e.g. "2026-01-01"
  updatedAt?: number; // Unix ms timestamp
  sourcePriority?: number; // 3 = official, 2 = internal, 1 = community
  sourcePriorityLabel?: SourcePriorityLabel;
  status: DocumentLifecycleStatus;
  supersedes?: string;
}

export interface ConflictCandidate {
  evidenceId: string;
  sourceDoc: string;
  text: string;
  score: number;
  pageNumber?: number;
  section?: string;
  chunkId?: string;
  metadata?: DocumentGovernanceMetadata;
}

export interface ConflictRecord {
  topicKey: string;
  claimType: "currency" | "duration" | "percentage";
  resolved: boolean;
  resolutionReason: string;
  winnerEvidenceId?: string;
  winnerSourceDoc?: string;
  supersededEvidenceIds: string[];
  candidates: Array<{
    evidenceId: string;
    sourceDoc: string;
    value: string;
    normalizedValue: number;
    status: DocumentLifecycleStatus;
    effectiveDate?: string;
    version?: string;
    sourcePriority: number;
  }>;
}

export interface ConflictAnalysisResult {
  hasConflicts: boolean;
  hasUnresolvedConflict: boolean;
  resolvedConflicts: ConflictRecord[];
  unresolvedConflicts: ConflictRecord[];
  supersededEvidenceIds: string[];
  guidanceBlock: string;
}

const PRIORITY_MAP: Record<string, { score: number; label: SourcePriorityLabel }> = {
  official: { score: 3, label: "official" },
  high: { score: 3, label: "official" },
  policy: { score: 3, label: "official" },
  internal: { score: 2, label: "internal" },
  medium: { score: 2, label: "internal" },
  wiki: { score: 2, label: "internal" },
  community: { score: 1, label: "community" },
  low: { score: 1, label: "community" },
  draft: { score: 1, label: "community" },
};

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "have", "your", "will",
  "are", "was", "were", "been", "being", "into", "over", "after", "under",
  "within", "per", "each", "more", "than", "then", "also", "such", "only",
  "must", "can", "may", "should", "would", "could", "all", "any", "not",
  "our", "you", "their", "they", "its", "has", "had", "does", "did",
]);

export function normalizeSourcePriority(raw?: string | number | null): {
  score: number;
  label: SourcePriorityLabel;
} {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw >= 3) return { score: 3, label: "official" };
    if (raw >= 2) return { score: 2, label: "internal" };
    return { score: 1, label: "community" };
  }
  if (typeof raw === "string") {
    const mapped = PRIORITY_MAP[raw.trim().toLowerCase()];
    if (mapped) return mapped;
  }
  return { score: 2, label: "internal" };
}

export function normalizeLifecycleStatus(raw?: string | null): DocumentLifecycleStatus {
  const lower = raw?.trim().toLowerCase();
  if (lower === "superseded" || lower === "deprecated" || lower === "outdated") {
    return "superseded";
  }
  if (lower === "archived" || lower === "retired") {
    return "archived";
  }
  if (lower === "draft" || lower === "preview") {
    return "draft";
  }
  return "active";
}

/**
 * Extracts governance metadata from structured RAG metadata and/or inline
 * document header tags (e.g. `[Version: 2.0] [Effective: 2026-01-01] [Status: active]`).
 */
export function extractGovernanceMetadata(
  text: string,
  entryMetadata?: Record<string, unknown> | null,
): DocumentGovernanceMetadata {
  const versionMatch = text.match(/\[(?:Version|Ver)\s*:\s*([^\]]+)\]/i);
  const effectiveMatch = text.match(/\[(?:Effective(?:\s*Date)?|Date)\s*:\s*(\d{4}-\d{2}-\d{2})\]/i);
  const statusMatch = text.match(/\[Status\s*:\s*([^\]]+)\]/i);
  const priorityMatch = text.match(/\[(?:Priority|Authority)\s*:\s*([^\]]+)\]/i);
  const supersedesMatch = text.match(/\[Supersedes\s*:\s*([^\]]+)\]/i);

  const rawPriority =
    (entryMetadata?.sourcePriority as string | number | undefined) ??
    priorityMatch?.[1];
  const { score, label } = normalizeSourcePriority(rawPriority);

  const rawStatus =
    (entryMetadata?.documentStatus as string | undefined) ??
    (entryMetadata?.status as string | undefined) ??
    statusMatch?.[1];

  const rawVersion =
    (entryMetadata?.version as string | undefined) ?? versionMatch?.[1]?.trim();

  const rawEffective =
    (entryMetadata?.effectiveDate as string | undefined) ??
    effectiveMatch?.[1]?.trim();

  const rawUpdatedAt =
    typeof entryMetadata?.updatedAt === "number"
      ? entryMetadata.updatedAt
      : undefined;

  return {
    ...(rawVersion ? { version: rawVersion } : {}),
    ...(rawEffective ? { effectiveDate: rawEffective } : {}),
    ...(rawUpdatedAt !== undefined ? { updatedAt: rawUpdatedAt } : {}),
    sourcePriority: score,
    sourcePriorityLabel: label,
    status: normalizeLifecycleStatus(rawStatus),
    ...(supersedesMatch?.[1]?.trim() || entryMetadata?.supersedes
      ? {
          supersedes: String(
            entryMetadata?.supersedes ?? supersedesMatch?.[1]?.trim(),
          ),
        }
      : {}),
  };
}

function parseVersionTuple(version?: string): number[] {
  if (!version) return [];
  const cleaned = version.trim().replace(/^v/i, "");
  return cleaned
    .split(".")
    .map((part) => parseInt(part.replace(/\D/g, ""), 10))
    .filter((num) => Number.isFinite(num));
}

function compareVersions(a?: string, b?: string): number {
  const va = parseVersionTuple(a);
  const vb = parseVersionTuple(b);
  if (va.length === 0 && vb.length === 0) return 0;
  const maxLen = Math.max(va.length, vb.length);
  for (let i = 0; i < maxLen; i++) {
    const da = va[i] ?? 0;
    const db = vb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return 0;
}

/**
 * Deterministic comparator: returns > 0 if `a` takes strict precedence over `b`,
 * < 0 if `b` takes strict precedence over `a`, or 0 on a true precedence tie.
 */
export function compareDocumentPrecedence(
  a?: DocumentGovernanceMetadata,
  b?: DocumentGovernanceMetadata,
): { winner: -1 | 0 | 1; reason: string } {
  const ma: DocumentGovernanceMetadata = a ?? { status: "active", sourcePriority: 2 };
  const mb: DocumentGovernanceMetadata = b ?? { status: "active", sourcePriority: 2 };

  // 1. Active status always beats non-active (superseded / archived / draft)
  const aActive = ma.status === "active";
  const bActive = mb.status === "active";
  if (aActive && !bActive) {
    return { winner: 1, reason: `active document supersedes ${mb.status} document` };
  }
  if (!aActive && bActive) {
    return { winner: -1, reason: `active document supersedes ${ma.status} document` };
  }

  // 2. Higher authority / source priority wins
  const pa = ma.sourcePriority ?? 2;
  const pb = mb.sourcePriority ?? 2;
  if (pa !== pb) {
    return {
      winner: pa > pb ? 1 : -1,
      reason: `higher source priority (${pa} vs ${pb})`,
    };
  }

  // 3. Newer effective date wins
  const ea = ma.effectiveDate ? Date.parse(ma.effectiveDate) : NaN;
  const eb = mb.effectiveDate ? Date.parse(mb.effectiveDate) : NaN;
  if (Number.isFinite(ea) && Number.isFinite(eb) && ea !== eb) {
    return {
      winner: ea > eb ? 1 : -1,
      reason: `newer effective date (${ma.effectiveDate} vs ${mb.effectiveDate})`,
    };
  }

  // 4. Higher version number wins
  const vCmp = compareVersions(ma.version, mb.version);
  if (vCmp !== 0) {
    return {
      winner: vCmp > 0 ? 1 : -1,
      reason: `newer document version (${ma.version ?? "unversioned"} vs ${mb.version ?? "unversioned"})`,
    };
  }

  // 5. Newer updatedAt timestamp wins
  const ua = ma.updatedAt ?? 0;
  const ub = mb.updatedAt ?? 0;
  if (ua > 0 && ub > 0 && ua !== ub) {
    return {
      winner: ua > ub ? 1 : -1,
      reason: "more recently updated timestamp",
    };
  }

  return { winner: 0, reason: "equal document precedence (unresolved conflict)" };
}

interface ExtractedClaim {
  claimType: "currency" | "duration" | "percentage";
  topicKey: string;
  rawValue: string;
  normalizedValue: number;
}

function extractTopicKeywords(context: string): string[] {
  const words = context
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));
  return Array.from(new Set(words));
}

function extractClaimsFromText(text: string): ExtractedClaim[] {
  const claims: ExtractedClaim[] = [];
  const patterns: Array<{
    type: ExtractedClaim["claimType"];
    regex: RegExp;
    parse: (match: RegExpExecArray) => number;
  }> = [
    {
      type: "currency",
      regex: /(\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/g,
      parse: (m) => parseFloat(m[1]!.replace(/[$,\s]/g, "")),
    },
    {
      type: "duration",
      regex: /\b(\d{1,4})\s+(days?|hours?|months?|years?)\b/gi,
      parse: (m) => {
        const val = parseFloat(m[1]!);
        const unit = m[2]!.toLowerCase();
        if (unit.startsWith("year")) return val * 365;
        if (unit.startsWith("month")) return val * 30;
        if (unit.startsWith("hour")) return Math.round((val / 24) * 100) / 100;
        return val;
      },
    },
    {
      type: "percentage",
      regex: /\b(\d{1,3}(?:\.\d{1,2})?)\s*%/g,
      parse: (m) => parseFloat(m[1]!),
    },
  ];

  const sentences = text.split(/(?<=[.!?\n])\s+/);
  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    const keywords = extractTopicKeywords(trimmed);
    if (keywords.length === 0) continue;

    // Canonicalize anchor domain topic when present so semantically aligned facts compare cleanly
    const topicAnchor =
      keywords.find((k) =>
        [
          "refund", "return", "window", "cancellation", "sla", "uptime",
          "price", "pricing", "fee", "cost", "subscription", "deductible",
          "warranty", "shipping", "delivery", "trial", "quota", "limit",
          "discount", "leave", "billing", "response",
        ].includes(k),
      ) ?? keywords[0]!;

    for (const p of patterns) {
      p.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = p.regex.exec(trimmed)) !== null) {
        const normalizedValue = p.parse(match);
        if (!Number.isFinite(normalizedValue)) continue;
        claims.push({
          claimType: p.type,
          topicKey: `${p.type}:${topicAnchor}`,
          rawValue: match[0].trim(),
          normalizedValue,
        });
      }
    }
  }

  return claims;
}

/**
 * Detects conflicting factual claims across retrieved evidence documents and
 * applies deterministic precedence rules. Unresolved ties are NEVER hidden.
 */
export function detectAndResolveConflicts(
  candidates: ConflictCandidate[],
): ConflictAnalysisResult {
  const byTopic = new Map<
    string,
    Array<{
      candidate: ConflictCandidate;
      claim: ExtractedClaim;
      metadata: DocumentGovernanceMetadata;
    }>
  >();

  for (const candidate of candidates) {
    const metadata =
      candidate.metadata ?? extractGovernanceMetadata(candidate.text);
    const claims = extractClaimsFromText(candidate.text);

    for (const claim of claims) {
      const bucket = byTopic.get(claim.topicKey) ?? [];
      bucket.push({ candidate, claim, metadata });
      byTopic.set(claim.topicKey, bucket);
    }
  }

  const resolvedConflicts: ConflictRecord[] = [];
  const unresolvedConflicts: ConflictRecord[] = [];
  const supersededIds = new Set<string>();

  for (const [topicKey, entries] of byTopic.entries()) {
    // Only compare claims across distinct source documents
    const uniqueDocs = new Set(entries.map((e) => e.candidate.sourceDoc));
    const uniqueValues = new Set(entries.map((e) => e.claim.normalizedValue));
    if (uniqueDocs.size < 2 || uniqueValues.size < 2) {
      continue;
    }

    // Deduplicate to the highest-precedence claim per sourceDoc for clean comparison
    const bestPerDoc = new Map<
      string,
      { candidate: ConflictCandidate; claim: ExtractedClaim; metadata: DocumentGovernanceMetadata }
    >();
    for (const entry of entries) {
      const existing = bestPerDoc.get(entry.candidate.sourceDoc);
      if (!existing) {
        bestPerDoc.set(entry.candidate.sourceDoc, entry);
      } else {
        const cmp = compareDocumentPrecedence(entry.metadata, existing.metadata);
        if (cmp.winner > 0) {
          bestPerDoc.set(entry.candidate.sourceDoc, entry);
        }
      }
    }

    const docEntries = Array.from(bestPerDoc.values());
    const distinctDocValues = new Set(docEntries.map((e) => e.claim.normalizedValue));
    if (distinctDocValues.size < 2) {
      continue;
    }

    // Find top-precedence winner(s)
    let winners = [docEntries[0]!];
    let lastReason = "";

    for (let i = 1; i < docEntries.length; i++) {
      const current = docEntries[i]!;
      const cmp = compareDocumentPrecedence(current.metadata, winners[0]!.metadata);
      if (cmp.winner > 0) {
        winners = [current];
        lastReason = cmp.reason;
      } else if (cmp.winner === 0) {
        winners.push(current);
      } else {
        lastReason = cmp.reason;
      }
    }

    const formattedCandidates = docEntries.map((e) => ({
      evidenceId: e.candidate.evidenceId,
      sourceDoc: e.candidate.sourceDoc,
      value: e.claim.rawValue,
      normalizedValue: e.claim.normalizedValue,
      status: e.metadata.status,
      effectiveDate: e.metadata.effectiveDate,
      version: e.metadata.version,
      sourcePriority: e.metadata.sourcePriority ?? 2,
    }));

    const claimType = docEntries[0]!.claim.claimType;
    const winnerValues = new Set(winners.map((w) => w.claim.normalizedValue));

    if (winnerValues.size === 1) {
      const winner = winners[0]!;
      const superseded = docEntries
        .filter((e) => e.candidate.evidenceId !== winner.candidate.evidenceId)
        .map((e) => e.candidate.evidenceId);
      superseded.forEach((id) => supersededIds.add(id));

      resolvedConflicts.push({
        topicKey,
        claimType,
        resolved: true,
        resolutionReason: lastReason || "higher document precedence",
        winnerEvidenceId: winner.candidate.evidenceId,
        winnerSourceDoc: winner.candidate.sourceDoc,
        supersededEvidenceIds: superseded,
        candidates: formattedCandidates,
      });
    } else {
      unresolvedConflicts.push({
        topicKey,
        claimType,
        resolved: false,
        resolutionReason:
          "Multiple active documents at equal precedence contain conflicting values.",
        supersededEvidenceIds: [],
        candidates: formattedCandidates,
      });
    }
  }

  let guidanceBlock = "";
  if (unresolvedConflicts.length > 0) {
    const details = unresolvedConflicts
      .map(
        (c) =>
          `- Topic "${c.topicKey}": ${c.candidates
            .map((cand) => `"${cand.value}" [Source: ${cand.sourceDoc}]`)
            .join(" vs ")}`,
      )
      .join("\n");
    guidanceBlock = `\n\nCRITICAL CONFLICT ALERT:\nThe retrieved active documents contain UNRESOLVED conflicting information:\n${details}\nYou MUST explicitly inform the user that the available documents conflict, cite each conflicting source, avoid silently picking one value or making unsupported claims, and offer to connect them with a human support specialist.`;
  } else if (resolvedConflicts.length > 0) {
    const details = resolvedConflicts
      .map(
        (c) =>
          `- Topic "${c.topicKey}": Prioritized [Source: ${c.winnerSourceDoc}] (${c.resolutionReason}). Superseded: ${c.supersededEvidenceIds.join(", ")}.`,
      )
      .join("\n");
    guidanceBlock = `\n\nDOCUMENT PRECEDENCE NOTICE:\n${details}\nAnswer using the authoritative active document and cite its source. You may briefly note that an older/superseded document contained a different value.`;
  }

  return {
    hasConflicts: resolvedConflicts.length > 0 || unresolvedConflicts.length > 0,
    hasUnresolvedConflict: unresolvedConflicts.length > 0,
    resolvedConflicts,
    unresolvedConflicts,
    supersededEvidenceIds: Array.from(supersededIds),
    guidanceBlock,
  };
}
