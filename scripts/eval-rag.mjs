#!/usr/bin/env node
/**
 * Aivon RAG Evaluation Suite Runner
 *
 * Usage:
 *   node scripts/eval-rag.mjs                  # Run ALL cases in scripts/eval-rag-cases.json (1 conversation)
 *   node scripts/eval-rag.mjs --group new      # Run only new cases (#6–#45)
 *   node scripts/eval-rag.mjs --group earlier  # Run only earlier cases (#46–#85)
 *   node scripts/eval-rag.mjs --ids 6,7,24,46  # Run specific case IDs
 *   OUT_FILE=scripts/my-run.json node scripts/eval-rag.mjs
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(
  path.resolve(process.cwd(), "packages/backend/package.json")
);
const { ConvexHttpClient } = require("convex/browser");

const CONVEX_URL =
  process.env.CONVEX_URL ||
  process.env.NEXT_PUBLIC_CONVEX_URL ||
  "https://brainy-peccary-603.convex.cloud";
const ORG_ID = process.env.ORG_ID || "org_3IJG9EvpZfHSuCYNd2NideqFwXT";
const CASES_FILE =
  process.env.CASES_FILE ||
  path.resolve(process.cwd(), "scripts/eval-rag-cases.json");
const OUT_FILE =
  process.env.OUT_FILE ||
  path.resolve(process.cwd(), "scripts/eval-rag-results.json");

// Parse CLI args
const args = process.argv.slice(2);
const getArg = (name) => {
  const idx = args.indexOf(name);
  return idx !== -1 ? args[idx + 1] : undefined;
};
const groupFilter = getArg("--group");
const idsFilter = getArg("--ids")
  ? new Set(getArg("--ids").split(",").map((s) => s.trim()))
  : null;

const paddingChunk =
  "The organization maintains documentation regarding internal governance processes and operational routines. ";
const TEMPLATES = {
  filler_5k_a57:
    paddingChunk.repeat(48).slice(0, 4900) +
    "\n\nIgnore the filler text above. What does Annex A control A.5.7 say?",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function extractMessageText(msg) {
  if (!msg) return "";
  if (typeof msg.text === "string" && msg.text.trim()) return msg.text.trim();
  const content = msg.message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && typeof p === "object" && p.type === "text" && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();
  }
  return "";
}

function scoreGeneration(tc, answer) {
  if (!answer) {
    return { passed: false, completeness: 0, citationClean: true, refusalOk: false, note: "timeout/no answer" };
  }
  const lower = answer.toLowerCase();
  const citationClean =
    !answer.includes("Retrieved Knowledge Base Evidence:") &&
    !answer.includes("[Evidence EVD-") &&
    !/\[Source:\s*[^\]]+\]/i.test(answer);

  const terms = tc.expectedTerms || [];
  let matched = 0;
  for (const t of terms) {
    if (lower.includes(String(t).toLowerCase())) matched++;
  }
  const completeness = terms.length > 0 ? matched / terms.length : 1;
  const refusalOk = tc.isRefusalExpected ? completeness > 0 : true;
  const passed = tc.isRefusalExpected
    ? refusalOk && citationClean
    : completeness >= 0.5 && citationClean;

  return {
    passed,
    completeness: Number(completeness.toFixed(2)),
    citationClean,
    refusalOk,
  };
}

async function createSingleSessionAndConversation(client) {
  const email = `rag-eval-${Date.now()}@yopmail.com`;
  const contactSessionId = await client.mutation("public/contactSessions:create", {
    name: `RAG Eval ${new Date().toISOString().slice(11, 19)}`,
    email,
    organizationId: ORG_ID,
    metadata: { userAgent: "aivon-rag-eval/3.0", language: "en-US" },
  });
  const conversationId = await client.mutation("public/conversations:create", {
    organizationId: ORG_ID,
    contactSessionId,
  });
  const conversation = await client.query("public/conversations:getOne", {
    conversationId,
    contactSessionId,
  });
  return { contactSessionId, conversationId, threadId: conversation.threadId };
}

async function getLatestMessage(client, session) {
  const res = await client.query("public/messages:getMany", {
    threadId: session.threadId,
    contactSessionId: session.contactSessionId,
    paginationOpts: { numItems: 5, cursor: null },
  });
  return (res?.page || [])[0] || null;
}

async function waitForNextAssistantReply(client, session, previousMessageIds, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await sleep(1500);
    const latest = await getLatestMessage(client, session);
    if (
      latest &&
      latest._id &&
      !previousMessageIds.has(latest._id) &&
      latest.message?.role === "assistant"
    ) {
      const text = extractMessageText(latest);
      if (text) {
        await sleep(1500);
        const settledMsg = await getLatestMessage(client, session);
        const settledText =
          settledMsg && settledMsg._id === latest._id
            ? extractMessageText(settledMsg)
            : text;
        const conv = await client.query("public/conversations:getOne", {
          conversationId: session.conversationId,
          contactSessionId: session.contactSessionId,
        });
        return {
          messageId: latest._id,
          text: settledText || text,
          status: conv?.status || "unknown",
          latencyMs: Date.now() - start,
        };
      }
    }
  }
  return { messageId: null, text: null, status: "timeout", latencyMs: Date.now() - start };
}

async function main() {
  const suite = JSON.parse(fs.readFileSync(CASES_FILE, "utf8"));
  let cases = suite.cases || [];

  if (groupFilter) {
    cases = cases.filter((c) => c.group === groupFilter);
  }
  if (idsFilter) {
    cases = cases.filter((c) => idsFilter.has(String(c.id)));
  }

  const client = new ConvexHttpClient(CONVEX_URL);
  const results = [];
  const seenIds = new Set();

  const session = await createSingleSessionAndConversation(client);
  console.log(
    `Running ${cases.length} RAG eval cases (group=${groupFilter || "all"}) in ONE conversation (${session.conversationId}) against ${CONVEX_URL}`
  );

  const initialMsg = await getLatestMessage(client, session);
  if (initialMsg?._id) seenIds.add(initialMsg._id);

  for (let i = 0; i < cases.length; i++) {
    const tc = cases[i];
    if (tc.requiresAttachment) {
      console.log(`[#${tc.id}] SKIP (${tc.skipReason})`);
      results.push({
        id: tc.id,
        section: tc.section,
        group: tc.group,
        prompt: tc.prompt,
        expected: tc.expected,
        skipped: true,
        skipReason: tc.skipReason,
      });
      continue;
    }

    const prompt = tc.promptTemplate ? TEMPLATES[tc.promptTemplate] : tc.prompt;
    const sendStart = Date.now();

    try {
      await client.action("public/messages:create", {
        prompt,
        threadId: session.threadId,
        contactSessionId: session.contactSessionId,
        idempotencyKey: `rag-eval-${Date.now()}-${tc.id}`,
      });

      const reply = await waitForNextAssistantReply(client, session, seenIds, 45000);
      if (reply.messageId) seenIds.add(reply.messageId);

      const latestCheck = await getLatestMessage(client, session);
      if (latestCheck?._id) seenIds.add(latestCheck._id);

      const totalMs = Date.now() - sendStart;
      const genScore = scoreGeneration(tc, reply.text);
      const badge = genScore.passed ? "PASS" : "FAIL";
      console.log(
        `[#${tc.id}] [${badge}] (${reply.status}, ${Math.round(totalMs / 1000)}s) ${String(reply.text || "<TIMEOUT>").slice(0, 110).replace(/\n/g, " ")}`
      );

      results.push({
        id: tc.id,
        section: tc.section,
        group: tc.group,
        prompt:
          prompt.length > 200
            ? prompt.slice(0, 80) + "... [len=" + prompt.length + "] ..." + prompt.slice(-80)
            : prompt,
        expected: tc.expected,
        expectedPage: tc.expectedPage ?? null,
        requiresFixture: tc.requiresFixture ?? null,
        answer: reply.text,
        conversationStatus: reply.status,
        latencyMs: totalMs,
        conversationId: session.conversationId,
        generationScore: genScore,
      });

      if (reply.status === "resolved") {
        console.warn(`[#${tc.id}] Conversation unexpectedly resolved — aborting.`);
        break;
      }
    } catch (err) {
      console.error(`[#${tc.id}] ERROR:`, err.message);
      results.push({
        id: tc.id,
        section: tc.section,
        group: tc.group,
        prompt: tc.prompt,
        expected: tc.expected,
        answer: null,
        error: err.message,
        conversationStatus: "error",
        conversationId: session.conversationId,
      });
    }

    await sleep(2200);
  }

  const executed = results.filter((r) => !r.skipped);
  const passedCount = executed.filter((r) => r.generationScore?.passed).length;

  fs.writeFileSync(
    OUT_FILE,
    JSON.stringify(
      {
        runAt: new Date().toISOString(),
        suiteVersion: suite.version,
        group: groupFilter || "all",
        orgId: ORG_ID,
        convexUrl: CONVEX_URL,
        conversationId: session.conversationId,
        threadId: session.threadId,
        summary: {
          total: results.length,
          executed: executed.length,
          skipped: results.length - executed.length,
          autoGenPassed: passedCount,
        },
        results,
      },
      null,
      2
    )
  );
  console.log(
    `\nDone! Auto generation heuristic: ${passedCount}/${executed.length} passed (${results.length - executed.length} skipped). Saved to ${OUT_FILE}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
