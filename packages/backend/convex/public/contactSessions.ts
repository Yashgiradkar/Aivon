import { ConvexError, v } from "convex/values";
import { mutation } from "../_generated/server";
import { Id } from "../_generated/dataModel";
import { SESSION_DURATION_MS } from "../constants";
import {
  CONTACT_SESSION_CREATE_MAX,
  CONTACT_SESSION_CREATE_WINDOW_MS,
  countEventsInWindow,
  isSafeOrganizationId,
  isValidEmail,
} from "../lib/requestSecurity";
import {
  createSignedSessionToken,
  verifySignedSessionToken,
} from "../lib/sessionToken";

function normalizePhoneNumber(rawPhone: string | undefined): string | undefined {
  if (!rawPhone) return undefined;
  const trimmed = rawPhone.trim();
  if (!trimmed) return undefined;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) {
    return undefined;
  }
  return hasPlus ? `+${digits}` : digits;
}

export const create = mutation({
  args: {
    name: v.string(),
    email: v.string(),
    phone: v.optional(v.string()),
    organizationId: v.string(),
    metadata: v.optional(
      v.object({
        userAgent: v.optional(v.string()),
        language: v.optional(v.string()),
        languages: v.optional(v.string()),
        platform: v.optional(v.string()),
        vendor: v.optional(v.string()),
        screenResolution: v.optional(v.string()),
        viewportSize: v.optional(v.string()),
        timezone: v.optional(v.string()),
        timezoneOffset: v.optional(v.number()),
        cookieEnabled: v.optional(v.boolean()),
        referrer: v.optional(v.string()),
        currentUrl: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const name = args.name.trim();
    const email = args.email.trim().toLowerCase();
    const organizationId = args.organizationId.trim();
    const normalizedPhone = normalizePhoneNumber(args.phone);
    if (args.phone && args.phone.trim().length > 0 && !normalizedPhone) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Please enter a valid phone number (7–15 digits).",
      });
    }
    if (
      !name ||
      name.length > 120 ||
      !isValidEmail(email) ||
      !isSafeOrganizationId(organizationId)
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Invalid contact session details",
      });
    }

    if (!metadataIsBounded(args.metadata)) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Contact metadata exceeds permitted limits",
      });
    }

    const now = Date.now();
    const recentSessions = await ctx.db
      .query("contactSessions")
      .withIndex("by_organization_id_and_email", (q) =>
        q.eq("organizationId", organizationId).eq("email", email),
      )
      .order("desc")
      .take(CONTACT_SESSION_CREATE_MAX);
    if (
      countEventsInWindow(
        recentSessions.map((session) => session._creationTime),
        now,
        CONTACT_SESSION_CREATE_WINDOW_MS,
      ) >= CONTACT_SESSION_CREATE_MAX
    ) {
      throw new ConvexError({
        code: "RATE_LIMITED",
        message: "Too many session attempts. Please wait and try again.",
      });
    }

    const expiresAt = now + SESSION_DURATION_MS;

    const contactSessionId = await ctx.db.insert("contactSessions", {
      name,
      email,
      ...(normalizedPhone ? { phone: normalizedPhone } : {}),
      organizationId,
      expiresAt,
      metadata: args.metadata,
    });

    return contactSessionId;
  },
});

function metadataIsBounded(
  metadata: Record<string, unknown> | undefined,
): boolean {
  if (!metadata) return true;
  return Object.values(metadata).every(
    (value) => typeof value !== "string" || value.length <= 512,
  );
}

export const issueSignedToken = mutation({
  args: {
    contactSessionId: v.id("contactSessions"),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);

    if (!contactSession || contactSession.expiresAt < Date.now()) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Contact session expired or not found",
      });
    }

    const token = await createSignedSessionToken({
      sessionId: contactSession._id,
      orgId: contactSession.organizationId,
      exp: contactSession.expiresAt,
    });

    return {
      sessionToken: token,
      expiresAt: contactSession.expiresAt,
    };
  },
});

export const validate = mutation({
  args: {
    contactSessionId: v.optional(v.id("contactSessions")),
    sessionToken: v.optional(v.string()),
    organizationId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // 1. If an HMAC-SHA256 signed session token is provided, cryptographically verify it
    if (args.sessionToken) {
      const tokenVerification = await verifySignedSessionToken(
        args.sessionToken,
        args.organizationId
      );
      if (!tokenVerification.valid || !tokenVerification.payload) {
        return {
          valid: false,
          reason:
            tokenVerification.reason ||
            "Cryptographic session token verification failed",
        };
      }

      const typedSessionId =
        tokenVerification.payload.sessionId as Id<"contactSessions">;
      const contactSession = await ctx.db
        .query("contactSessions")
        .filter((q) => q.eq(q.field("_id"), typedSessionId))
        .first();
      if (!contactSession || contactSession.expiresAt < Date.now()) {
        return { valid: false, reason: "Contact session expired or not found" };
      }

      return { valid: true, sessionId: contactSession._id };
    }

    // 2. Fallback to raw database ID validation for backward compatibility
    if (!args.contactSessionId) {
      return { valid: false, reason: "No contact session identifier provided" };
    }

    const contactSession = await ctx.db.get(args.contactSessionId);

    if (!contactSession) {
      return { valid: false, reason: "Contact session not found" };
    }

    if (contactSession.expiresAt < Date.now()) {
      return { valid: false, reason: "Contact session expired" };
    }

    return { valid: true };
  },
});
