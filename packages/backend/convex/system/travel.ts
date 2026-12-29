import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { internal } from "../_generated/api";
import {
  TRAVEL_TURN_MAX_REQUESTS,
  TRAVEL_TURN_WINDOW_MS,
} from "../lib/requestSecurity";

const TRAVEL_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export const prepareTurn = internalMutation({
  args: {
    sessionToken: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("travelSessions")
      .withIndex("by_session_token", (q) =>
        q.eq("sessionToken", args.sessionToken),
      )
      .first();

    if (!session) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Travel session not found or has expired.",
      });
    }

    if (args.now - session.lastActiveAt > TRAVEL_SESSION_TTL_MS) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Travel session expired",
      });
    }

    const turnLimit = await ctx.runMutation(
      internal.system.rateLimits.checkKeyedWindow,
      {
        key: `travel_turn:${session._id}`,
        maxRequests: TRAVEL_TURN_MAX_REQUESTS,
        windowMs: TRAVEL_TURN_WINDOW_MS,
      },
    );
    if (!turnLimit.allowed) {
      throw new ConvexError({
        code: "RATE_LIMITED",
        message: "Too many travel requests. Please wait and try again.",
      });
    }

    return session;
  },
});

export const getSearchCache = internalQuery({
  args: {
    cacheKey: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const entry = await ctx.db
      .query("travelSearchCache")
      .withIndex("by_cache_key", (q) => q.eq("cacheKey", args.cacheKey))
      .first();
    if (!entry) return null;
    if (entry.expiresAt <= args.now) return null;
    return entry;
  },
});

export const setSearchCache = internalMutation({
  args: {
    cacheKey: v.string(),
    provider: v.union(
      v.literal("duffel_sandbox"),
      v.literal("rapidapi_irctc"),
      v.literal("fallback_snapshot"),
      v.literal("llm_estimate"),
    ),
    payload: v.string(),
    ttlMs: v.number(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("travelSearchCache")
      .withIndex("by_cache_key", (q) => q.eq("cacheKey", args.cacheKey))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        provider: args.provider,
        payload: args.payload,
        hitCount: existing.hitCount + 1,
        createdAt: args.now,
        expiresAt: args.now + args.ttlMs,
      });
      return existing._id;
    }

    return await ctx.db.insert("travelSearchCache", {
      cacheKey: args.cacheKey,
      provider: args.provider,
      payload: args.payload,
      hitCount: 0,
      createdAt: args.now,
      expiresAt: args.now + args.ttlMs,
    });
  },
});

export const recordBooking = internalMutation({
  args: {
    sessionId: v.id("travelSessions"),
    organizationId: v.string(),
    bookingReference: v.string(),
    transportMode: v.union(
      v.literal("train"),
      v.literal("flight"),
      v.literal("bus"),
    ),
    origin: v.string(),
    originCode: v.string(),
    destination: v.string(),
    destinationCode: v.string(),
    travelDate: v.string(),
    departureTime: v.string(),
    arrivalTime: v.string(),
    serviceName: v.string(),
    serviceNumber: v.string(),
    fare: v.number(),
    currency: v.string(),
    passengers: v.array(
      v.object({
        name: v.string(),
        age: v.number(),
        gender: v.string(),
        seatNumber: v.optional(v.string()),
        status: v.string(),
      }),
    ),
    idempotencyKey: v.string(),
    source: v.optional(v.string()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("travelBookings")
      .withIndex("by_idempotency_key", (q) =>
        q.eq("idempotencyKey", args.idempotencyKey),
      )
      .first();

    if (existing) {
      return {
        bookingReference: existing.bookingReference,
        totalFare: existing.fare,
        passengers: existing.passengers,
        confirmedAt: existing.createdAt,
        duplicate: true,
      };
    }

    await ctx.db.insert("travelBookings", {
      organizationId: args.organizationId,
      travelSessionId: args.sessionId,
      bookingReference: args.bookingReference,
      transportMode: args.transportMode,
      origin: args.origin,
      originCode: args.originCode,
      destination: args.destination,
      destinationCode: args.destinationCode,
      travelDate: args.travelDate,
      departureTime: args.departureTime,
      arrivalTime: args.arrivalTime,
      serviceName: args.serviceName,
      serviceNumber: args.serviceNumber,
      fare: args.fare,
      currency: args.currency,
      passengers: args.passengers,
      status: "confirmed",
      source: args.source,
      idempotencyKey: args.idempotencyKey,
      createdAt: args.now,
      updatedAt: args.now,
    });

    await ctx.db.patch(args.sessionId, {
      status: "BOOKED",
      bookingReference: args.bookingReference,
      confirmedAt: args.now,
      confirmationRequired: false,
      lastActiveAt: args.now,
      updatedAt: args.now,
    });

    return {
      bookingReference: args.bookingReference,
      totalFare: args.fare,
      passengers: args.passengers,
      confirmedAt: args.now,
      duplicate: false,
    };
  },
});

export const persistTurnResult = internalMutation({
  args: {
    sessionId: v.id("travelSessions"),
    nextState: v.union(
      v.literal("GREETING"),
      v.literal("COLLECTING_REQUIREMENTS"),
      v.literal("CLARIFYING"),
      v.literal("SEARCHING"),
      v.literal("PRESENTING_OPTIONS"),
      v.literal("AWAITING_SELECTION"),
      v.literal("COLLECTING_PASSENGER_DETAILS"),
      v.literal("AWAITING_CONFIRMATION"),
      v.literal("EXECUTING_BOOKING"),
      v.literal("BOOKED"),
      v.literal("CANCELLED"),
      v.literal("FAILED"),
    ),
    updatedSlots: v.object({
      transportMode: v.optional(
        v.union(v.literal("train"), v.literal("flight"), v.literal("bus")),
      ),
      origin: v.optional(v.string()),
      originCode: v.optional(v.string()),
      destination: v.optional(v.string()),
      destinationCode: v.optional(v.string()),
      travelDate: v.optional(v.string()),
      departureWindowStart: v.optional(v.string()),
      departureWindowEnd: v.optional(v.string()),
      passengerCount: v.optional(v.number()),
      passengers: v.optional(
        v.array(
          v.object({
            name: v.string(),
            age: v.optional(v.number()),
            gender: v.optional(v.string()),
          }),
        ),
      ),
      selectedOptionId: v.optional(v.string()),
      preference: v.optional(v.string()),
    }),
    searchResults: v.optional(v.string()),
    selectedOption: v.optional(v.string()),
    hotelResults: v.optional(v.string()),
    placesResults: v.optional(v.string()),
    itinerary: v.optional(v.string()),
    conversationHistory: v.optional(v.string()),
    bookingReference: v.optional(v.string()),
    confirmationRequired: v.boolean(),
    lastSpokenTurn: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.get(args.sessionId);
    if (!existing) return;

    await ctx.db.patch(args.sessionId, {
      status: args.nextState,
      extractedSlots: args.updatedSlots,
      searchResults: args.searchResults ?? existing.searchResults,
      selectedOption: args.selectedOption ?? existing.selectedOption,
      hotelResults: args.hotelResults ?? existing.hotelResults,
      placesResults: args.placesResults ?? existing.placesResults,
      itinerary: args.itinerary ?? existing.itinerary,
      conversationHistory:
        args.conversationHistory ?? existing.conversationHistory,
      bookingReference: args.bookingReference ?? existing.bookingReference,
      confirmationRequired: args.confirmationRequired,
      lastSpokenTurn: args.lastSpokenTurn,
      lastActiveAt: args.now,
      updatedAt: args.now,
    });
  },
});
