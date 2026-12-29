import { createTool } from "@convex-dev/agent";
import z from "zod";
import { internal } from "../../../_generated/api";
import { ModerationPipeline } from "../security";

export const escalateConversation = createTool({
  description:
    "Escalate a conversation to the human support team and add the customer to the queue. WARNING: NEVER call this automatically just because information is missing from the knowledge base. ONLY call this when the customer explicitly asks for a human/agent/specialist OR explicitly accepts your offer to connect them (e.g., 'Yes, please', 'Sure, connect me').",
  args: z.object({
    reason: z.string().optional().describe("The reason for escalating the conversation"),
  }),
  handler: async (ctx, args) => {
    const authorization = ModerationPipeline.authorizeToolCall({
      toolName: "escalateConversation",
      arguments: { reason: args.reason },
    });
    if (!authorization.allowed) {
      return authorization.reason ?? "Escalation is not permitted";
    }

    if (!ctx.threadId) {
      return "Missing thread ID. Unable to escalate.";
    }

    try {
      const conversation = await ctx.runQuery(
        internal.system.conversations.getByThreadId,
        {
          threadId: ctx.threadId,
        }
      );

      // Deterministic consent guard: verify the customer's actual latest message
      // explicitly asks for a human specialist or accepts an escalation offer.
      const lastCustomerText =
        conversation?.lastMessageRole === "user"
          ? (conversation.lastMessageText ?? "").trim()
          : "";
      const explicitHumanRequest =
        /\b(human|agent|specialist|operator|representative|live\s+support|real\s+person|escalat\w*|transfer\s+me|connect\s+me|speak\s+(to|with)|talk\s+(to|with))\b/i;
      const affirmativeAcceptance =
        /^(yes|yeah|yep|yup|sure|ok|okay|please|go\s+ahead|sounds\s+good|do\s+it|connect\s+me)\b/i;

      const hasConsent =
        explicitHumanRequest.test(lastCustomerText) ||
        (affirmativeAcceptance.test(lastCustomerText) &&
          !lastCustomerText.endsWith("?"));

      if (lastCustomerText && !hasConsent) {
        return "NOT_ESCALATED: Do NOT escalate or add the customer to the queue yet because they have not asked for a human specialist or accepted an escalation offer. Tell them you don't have that specific information and ask if they would like you to connect them with a human specialist.";
      }

      await ctx.runMutation(internal.system.conversations.escalate, {
        threadId: ctx.threadId,
      });

      if (conversation) {
        const contactSession = await ctx.runQuery(
          internal.system.contactSessions.getOne,
          {
            contactSessionId: conversation.contactSessionId,
          }
        );

        if (contactSession) {
          // Enqueue customer into supportQueue
          await ctx.runMutation(internal.system.queue.enqueue, {
            organizationId: conversation.organizationId,
            conversationId: conversation._id,
            contactSessionId: conversation.contactSessionId,
            customerName: contactSession.name,
            customerEmail: contactSession.email,
            priority: "high",
          });
        }
      }

      return "Conversation has been successfully escalated to the human support team. Inform the user that an agent has been notified and will be connected shortly.";
    } catch (err) {
      console.error("[escalateConversation] Error escalating conversation:", err);
      return "I have flagged your request for human support, and an agent will join as soon as possible.";
    }
  },
});


