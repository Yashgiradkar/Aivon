/**
 * Lightweight Claim-Level Faithfulness Scorer (NLI-style Grounding Check)
 *
 * Runs deterministically in <1ms inside Convex V8 isolates with zero extra LLM cost.
 * Detects ungrounded numeric facts, policy IDs, and unsupported claims by checking
 * whether each factual sentence in the agent's answer is entailed by retrieved evidence.
 */

export interface FaithfulnessCheckResult {
  score: number; // 0.0 to 1.0
  pass: boolean; // true when score >= threshold and no ungrounded numbers/codes
  supportedClaims: string[];
  unsupportedClaims: string[];
  ungroundedNumbers: string[];
  totalClaims: number;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "have", "will",
  "are", "was", "were", "been", "being", "about", "into", "over", "after", "before",
  "can", "could", "would", "should", "may", "might", "also", "just", "only", "please",
  "here", "there", "their", "our", "you", "not", "but", "they", "them", "what", "when",
]);

function extractContentTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\[source:[^\]]+\]/gi, "")
    .replace(/[^a-z0-9.\-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOP_WORDS.has(t));
}

function extractNumbersAndCodes(text: string): string[] {
  const matches = text.match(/\b(?:[A-Z]{2,}-\d+|\$?\d+(?:\.\d+)?%?)\b/g) ?? [];
  return Array.from(new Set(matches.map((m) => m.toLowerCase())));
}

export function scoreFaithfulnessAgainstEvidence(
  agentAnswer: string,
  retrievedEvidence: string,
  options: { passThreshold?: number; claimOverlapThreshold?: number } = {}
): FaithfulnessCheckResult {
  const passThreshold = options.passThreshold ?? 0.7;
  const claimOverlapThreshold = options.claimOverlapThreshold ?? 0.45;

  const cleanAnswer = agentAnswer.trim();
  if (!cleanAnswer) {
    return {
      score: 1,
      pass: true,
      supportedClaims: [],
      unsupportedClaims: [],
      ungroundedNumbers: [],
      totalClaims: 0,
    };
  }

  const evidenceLower = retrievedEvidence.toLowerCase();
  const evidenceTokens = new Set(extractContentTokens(retrievedEvidence));

  // Split answer into sentence-level claims (skip pure polite/closing sentences)
  const rawSentences = cleanAnswer
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  const factualClaims = rawSentences.filter(
    (s) =>
      !/^(hi|hello|thank you|thanks|is there anything else|glad i could help|would you like me to connect)/i.test(
        s
      )
  );

  const answerNumbers = extractNumbersAndCodes(cleanAnswer);
  const ungroundedNumbers = answerNumbers.filter((num) => !evidenceLower.includes(num));

  const supportedClaims: string[] = [];
  const unsupportedClaims: string[] = [];

  for (const claim of factualClaims) {
    const tokens = extractContentTokens(claim);
    if (tokens.length === 0) {
      supportedClaims.push(claim);
      continue;
    }

    let matched = 0;
    for (const token of tokens) {
      if (evidenceTokens.has(token)) {
        matched++;
      }
    }

    const overlapRatio = matched / tokens.length;
    if (overlapRatio >= claimOverlapThreshold) {
      supportedClaims.push(claim);
    } else {
      unsupportedClaims.push(claim);
    }
  }

  const totalClaims = supportedClaims.length + unsupportedClaims.length;
  const rawScore = totalClaims === 0 ? 1 : supportedClaims.length / totalClaims;
  const penalty = Math.min(0.4, ungroundedNumbers.length * 0.2);
  const score = Number(Math.max(0, rawScore - penalty).toFixed(3));

  return {
    score,
    pass: score >= passThreshold && ungroundedNumbers.length === 0,
    supportedClaims,
    unsupportedClaims,
    ungroundedNumbers,
    totalClaims,
  };
}
