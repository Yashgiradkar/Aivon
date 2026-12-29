import { v } from "convex/values";
import { query } from "../_generated/server";

export const getLineageForConversation = query({
  args: {
    conversationId: v.id("conversations"),
    contactSessionId: v.id("contactSessions"),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (!contactSession || contactSession.expiresAt < Date.now()) {
      return [];
    }

    // Source attribution and retrieved document metadata are restricted to operators and admins.
    // Return an empty list rather than throwing so any stale/cached widget client degrades gracefully.
    return [];
  },
});

