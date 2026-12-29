import { Id } from "../../../_generated/dataModel";
import { createDuffelSandboxOrder, searchDuffelOffers } from "./duffel";
import { generateMockTrainBookingDetails, searchIrctcTrains } from "./irctc";
import { travelProvider } from "./provider";
import {
  getDayOfWeekKey,
  getStaticFallbackOptions,
  resolveCityCodes,
} from "./staticFallbacks";
import {
  BookingResult,
  Passenger,
  TravelDataSource,
  TravelOption,
  TravelSearchParams,
} from "./types";

export const FLIGHT_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const TRAIN_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface TravelCacheBridge {
  get: (cacheKey: string) => Promise<{
    provider: TravelDataSource;
    payload: string;
  } | null>;
  set: (args: {
    cacheKey: string;
    provider: TravelDataSource;
    payload: string;
    ttlMs: number;
  }) => Promise<void>;
}

/**
 * Cost-efficient live search router:
 * - Flights: 15-min Convex cache -> Duffel Sandbox API -> Static JSON snapshot -> LLM estimate
 * - Trains:  24-hr Convex cache -> RapidAPI IRCTC wrapper -> Static JSON snapshot -> LLM estimate
 * - Buses:   LLM estimate
 */
export async function searchTransportWithCache(
  params: TravelSearchParams,
  cache?: TravelCacheBridge,
): Promise<{
  options: TravelOption[];
  source: TravelDataSource;
  cached: boolean;
  notice?: string;
}> {
  const originCodes = resolveCityCodes(params.origin);
  const destCodes = resolveCityCodes(params.destination);
  const pax = Math.min(6, Math.max(1, params.passengerCount || 1));

  const tryFlights = !params.transportMode || params.transportMode === "flight";
  const tryTrains = !params.transportMode || params.transportMode === "train";
  const combinedOptions: TravelOption[] = [];
  let anyCached = false;
  let primarySource: TravelDataSource = "fallback_snapshot";
  const notices: string[] = [];

  // 1. FLIGHTS: Duffel Sandbox + 15-min cache
  if (tryFlights) {
    const fromCode = originCodes?.iata || params.origin.slice(0, 3).toUpperCase();
    const toCode = destCodes?.iata || params.destination.slice(0, 3).toUpperCase();
    const cacheKey = `flights:${fromCode}:${toCode}:${params.travelDate}:${pax}`;
    let flightResolved = false;

    if (cache) {
      const hit = await cache.get(cacheKey);
      if (hit && hit.provider !== "llm_estimate") {
        try {
          const parsed = JSON.parse(hit.payload) as TravelOption[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            combinedOptions.push(...parsed.map((o) => ({ ...o, cached: true })));
            primarySource = hit.provider;
            anyCached = true;
            flightResolved = true;
          }
        } catch {
          // ignore malformed cache entry
        }
      }
    }

    if (!flightResolved) {
      const duffelResults = await searchDuffelOffers({
        originIata: fromCode,
        destinationIata: toCode,
        travelDate: params.travelDate,
        passengerCount: pax,
      });

      if (duffelResults && duffelResults.length > 0) {
        if (cache) {
          await cache.set({
            cacheKey,
            provider: "duffel_sandbox",
            payload: JSON.stringify(duffelResults),
            ttlMs: FLIGHT_CACHE_TTL_MS,
          });
        }
        combinedOptions.push(...duffelResults);
        primarySource = "duffel_sandbox";
        flightResolved = true;
      } else if (duffelResults === null && !process.env.DUFFEL_API_KEY?.trim()) {
        notices.push("Live flight search requires DUFFEL_API_KEY in Convex env.");
      }
    }

    if (!flightResolved) {
      const staticFlights = getStaticFallbackOptions({
        mode: "flight",
        originCode: fromCode,
        destinationCode: toCode,
        travelDate: params.travelDate,
      });
      if (staticFlights.length > 0) {
        if (cache) {
          await cache.set({
            cacheKey,
            provider: "fallback_snapshot",
            payload: JSON.stringify(staticFlights),
            ttlMs: FLIGHT_CACHE_TTL_MS,
          });
        }
        combinedOptions.push(...staticFlights);
        if (primarySource !== "duffel_sandbox") {
          primarySource = "fallback_snapshot";
        }
      }
    }
  }

  // 2. TRAINS: RapidAPI IRCTC + 24-hr cache (keyed by day of week)
  if (tryTrains) {
    const fromCode = originCodes?.irctc || params.origin.slice(0, 4).toUpperCase();
    const toCode = destCodes?.irctc || params.destination.slice(0, 4).toUpperCase();
    const dow = getDayOfWeekKey(params.travelDate);
    const cacheKey = `trains:${fromCode}:${toCode}:${dow}`;
    let trainResolved = false;

    if (destCodes?.railNote) {
      notices.push(destCodes.railNote);
    }
    if (originCodes?.railNote) {
      notices.push(originCodes.railNote);
    }

    if (cache) {
      const hit = await cache.get(cacheKey);
      if (hit && hit.provider !== "llm_estimate") {
        try {
          const parsed = JSON.parse(hit.payload) as TravelOption[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            combinedOptions.push(...parsed.map((o) => ({ ...o, cached: true })));
            if (primarySource !== "duffel_sandbox") {
              primarySource = hit.provider;
            }
            anyCached = true;
            trainResolved = true;
          }
        } catch {
          // ignore malformed cache entry
        }
      }
    }

    if (!trainResolved) {
      const irctcResults = await searchIrctcTrains({
        fromStationCode: fromCode,
        toStationCode: toCode,
        travelDate: params.travelDate,
      });

      if (irctcResults && irctcResults.length > 0) {
        if (cache) {
          await cache.set({
            cacheKey,
            provider: "rapidapi_irctc",
            payload: JSON.stringify(irctcResults),
            ttlMs: TRAIN_CACHE_TTL_MS,
          });
        }
        combinedOptions.push(...irctcResults);
        if (primarySource !== "duffel_sandbox") {
          primarySource = "rapidapi_irctc";
        }
        trainResolved = true;
      } else if (irctcResults === null && !process.env.RAPIDAPI_KEY?.trim()) {
        notices.push("Live train search requires RAPIDAPI_KEY in Convex env.");
      }
    }

    if (!trainResolved) {
      const staticTrains = getStaticFallbackOptions({
        mode: "train",
        originCode: fromCode,
        destinationCode: toCode,
        travelDate: params.travelDate,
      });
      if (staticTrains.length > 0) {
        if (cache) {
          await cache.set({
            cacheKey,
            provider: "fallback_snapshot",
            payload: JSON.stringify(staticTrains),
            ttlMs: TRAIN_CACHE_TTL_MS,
          });
        }
        combinedOptions.push(...staticTrains);
      }
    }
  }

  if (combinedOptions.length > 0) {
    return {
      options: combinedOptions,
      source: primarySource,
      cached: anyCached,
      notice: notices.length > 0 ? notices.join(" ") : undefined,
    };
  }

  // Do NOT fabricate impossible schedules via LLM when live providers are missing.
  return {
    options: [],
    source: "fallback_snapshot",
    cached: false,
    notice:
      notices.length > 0
        ? notices.join(" ")
        : "No verified live schedule is available for this route right now.",
  };
}

/**
 * Executes a simulated booking across the appropriate provider:
 * - Duffel Sandbox flights -> POST /air/orders with balance payment
 * - Indian trains -> realistic 10-digit PNR + coach/berth allocation
 * - Other modes -> deterministic local reservation
 */
export async function executeTravelBooking(params: {
  organizationId: string;
  travelSessionId: Id<"travelSessions">;
  option: TravelOption;
  passengers: Passenger[];
  idempotencyKey: string;
  confirmedByCustomer: boolean;
}): Promise<BookingResult> {
  if (!params.confirmedByCustomer) {
    return {
      success: false,
      bookingReference: "",
      status: "failed",
      option: params.option,
      passengers: params.passengers,
      totalFare: 0,
      confirmedAt: 0,
      error: "Explicit customer confirmation is required before booking.",
    };
  }

  // 1. Live Duffel Sandbox Order for Duffel-sourced flight offers
  if (
    params.option.transportMode === "flight" &&
    params.option.source === "duffel_sandbox" &&
    params.option.externalOfferId
  ) {
    const duffelOrder = await createDuffelSandboxOrder({
      offerId: params.option.externalOfferId,
      amount: String(params.option.fare),
      currency: params.option.currency,
      passengers: params.passengers,
    });

    if (duffelOrder.success && duffelOrder.bookingReference) {
      return {
        success: true,
        bookingReference: duffelOrder.bookingReference,
        status: "confirmed",
        option: params.option,
        passengers: params.passengers.map((p, idx) => ({
          ...p,
          seatNumber: p.seatNumber || `${12 + idx}A`,
          status: "CONFIRMED",
        })),
        totalFare: params.option.fare * Math.max(1, params.passengers.length),
        confirmedAt: Date.now(),
      };
    }
  }

  // 2. Local Mock Train Order Engine (10-digit PNR + coach/berth)
  if (params.option.transportMode === "train") {
    const { pnr, coachBerth } = generateMockTrainBookingDetails(
      params.idempotencyKey,
    );
    const fareCalc = await travelProvider.calculateFare(
      params.option.id,
      params.passengers.length,
      params.option,
    );
    return {
      success: true,
      bookingReference: pnr,
      status: "confirmed",
      option: params.option,
      passengers: params.passengers.map((p, idx) => ({
        ...p,
        seatNumber: p.seatNumber || (idx === 0 ? coachBerth : `B1-${40 + idx}`),
        status: "CONFIRMED",
      })),
      totalFare: fareCalc.totalFare,
      confirmedAt: Date.now(),
    };
  }

  // 3. Fallback deterministic local booking
  return await travelProvider.initiateBooking({
    organizationId: params.organizationId,
    travelSessionId: params.travelSessionId,
    optionId: params.option.id,
    resolvedOption: params.option,
    passengers: params.passengers,
    idempotencyKey: params.idempotencyKey,
    confirmedByCustomer: true,
  });
}
