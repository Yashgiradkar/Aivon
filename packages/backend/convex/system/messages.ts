import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { components, internal } from "../_generated/api";
import { saveMessage } from "@convex-dev/agent";
import { orchestrateConversationTurn } from "./ai/orchestration";

/**
 * Asynchronous Agent Turn Worker
 *
 * Scheduled immediately by `public/messages.ts:create` via `ctx.scheduler.runAfter(0, ...)`
 * so the customer's message write returns in milliseconds without blocking on LLM APIs.
 * Convex pushes the resulting assistant message (or fallback) reactively over WebSockets.
 */
export const processAgentTurn = internalAction({
  args: {
    organizationId: v.string(),
    conversationId: v.id("conversations"),
    threadId: v.string(),
    contactSessionId: v.id("contactSessions"),
    customerIdentifier: v.string(),
    prompt: v.string(),
    promptMessageId: v.string(),
    idempotencyKey: v.optional(v.string()),
    estimatedTokensReserved: v.number(),
  },
  handler: async (ctx, args) => {
    let totalTokensUsed = 0;

    try {
      let orchestration;
      try {
        orchestration = await orchestrateConversationTurn(ctx, {
          organizationId: args.organizationId,
          conversationId: args.conversationId,
          threadId: args.threadId,
          contactSessionId: args.contactSessionId,
          prompt: args.prompt,
          promptMessageId: args.promptMessageId,
          channel: "chat",
          ...(args.idempotencyKey
            ? { idempotencyKey: args.idempotencyKey }
            : {}),
        });
      } catch (providerErr) {
        console.error(
          "[system.messages.processAgentTurn] AI provider/orchestration error:",
          providerErr,
        );
        const fallbackText =
          "I'm having temporary trouble reaching our AI service. Your message has been saved and I've notified a human specialist to assist you shortly.";
        await saveMessage(ctx, components.agent, {
          threadId: args.threadId,
          message: {
            role: "assistant",
            content: fallbackText,
          },
        });
        await ctx.runMutation(internal.system.conversations.updateLastMessage, {
          conversationId: args.conversationId,
          lastMessageText: fallbackText,
          lastMessageRole: "assistant",
          lastMessageAt: Date.now(),
        });
        try {
          await ctx.runMutation(internal.system.conversations.escalate, {
            threadId: args.threadId,
          });
        } catch (escalateErr) {
          console.error(
            "[system.messages.processAgentTurn] Auto-escalation failed:",
            escalateErr,
          );
        }
        return {
          fallbackUsed: true,
        };
      }

      const lastText = orchestration.responseMessage;
      totalTokensUsed = orchestration.totalTokensUsed;

      if (!orchestration.assistantSavedInThread && lastText) {
        await saveMessage(ctx, components.agent, {
          threadId: args.threadId,
          message: {
            role: "assistant",
            content: lastText,
          },
        });
      }

      await ctx.runMutation(internal.system.conversations.updateLastMessage, {
        conversationId: args.conversationId,
        lastMessageText: lastText,
        lastMessageRole: "assistant",
        lastMessageAt: Date.now(),
      });

      if (!orchestration.executionId.startsWith("blocked_")) {
        await ctx.runMutation(internal.system.jobs.enqueueJob, {
          organizationId: args.organizationId,
          jobType: "memory_extraction",
          payload: JSON.stringify({
            organizationId: args.organizationId,
            customerIdentifier: args.customerIdentifier,
            conversationId: args.conversationId,
            text: `Customer: ${args.prompt}\nAssistant: ${lastText}`,
          }),
        });
      }

      return {
        fallbackUsed: false,
        executionId: orchestration.executionId,
      };
    } finally {
      await ctx.runMutation(internal.system.rateLimits.reconcileTokens, {
        organizationId: args.organizationId,
        estimatedTokensReserved: args.estimatedTokensReserved,
        actualTokensUsed: totalTokensUsed,
      });
    }
  },
});
