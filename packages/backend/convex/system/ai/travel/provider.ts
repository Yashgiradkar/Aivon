import { openai } from "@ai-sdk/openai";
import { generateObject } from "ai";
import { z } from "zod";
import { Id } from "../../../_generated/dataModel";
import {
  BookingResult,
  Passenger,
  TravelOption,
  TravelProviderInterface,
  TravelSearchParams,
} from "./types";

const travelOptionSchema = z.object({
  transportMode: z.enum(["train", "flight", "bus"]),
  providerName: z.string().min(1).max(80),
  serviceNumber: z.string().min(1).max(32),
  serviceName: z.string().min(1).max(100),
  origin: z.string().min(1).max(80),
  originCode: z.string().min(2).max(10),
  destination: z.string().min(1).max(80),
  destinationCode: z.string().min(2).max(10),
  departureTime: z.string().regex(/^\d{2}:\d{2}$/),
  arrivalTime: z.string().regex(/^\d{2}:\d{2}$/),
  duration: z.string().min(2).max(32),
  fare: z.number().positive(),
  currency: z.string().min(3).max(5).default("INR"),
  availableSeats: z.number().int().min(0).max(500),
  seatClass: z.string().min(1).max(50),
  stops: z.number().int().min(0).max(30),
  isRecommended: z.boolean().optional(),
});

const travelSearchResponseSchema = z.object({
  options: z.array(travelOptionSchema).max(6),
});

function isValidTravelOption(
  option: TravelOption | null | undefined,
): option is TravelOption {
  return Boolean(
    option &&
      option.id &&
      option.origin &&
      option.destination &&
      option.serviceName &&
      option.serviceNumber &&
      Number.isFinite(option.fare) &&
      option.fare > 0 &&
      Number.isFinite(option.availableSeats) &&
      option.availableSeats > 0,
  );
}

/**
 * Live LLM-backed travel schedule provider.
 * Fetches route-appropriate schedules on demand via OpenAI structured output
 * instead of relying on hardcoded mock schedules.
 */
export class LiveLLMTravelProvider implements TravelProviderInterface {
  private static cachedBookings = new Map<string, BookingResult>();

  public async search(params: TravelSearchParams): Promise<TravelOption[]> {
    const modeLabel = params.transportMode
      ? `${params.transportMode} services only`
      : "trains, flights, or buses";

    const windowConstraint =
      params.departureWindowStart || params.departureWindowEnd
        ? `Departure time window: between ${params.departureWindowStart || "00:00"} and ${params.departureWindowEnd || "23:59"} (24-hour HH:MM format). Strictly return options departing within this window whenever realistic services exist.`
        : "No specific departure time window; include a good spread across the day.";

    const { object } = await generateObject({
      model: openai("gpt-4o-mini"),
      schema: travelSearchResponseSchema,
      temperature: 0.2,
      system: [
        "You are a travel schedule data engine for Indian domestic routes (trains, flights, buses).",
        "Return realistic, accurate real-world service names, operators, service numbers, station/airport codes, approximate durations, and typical INR fares for the requested route.",
        "Use 24-hour HH:MM format for departureTime and arrivalTime.",
        "Ensure all serviceNumber values are unique across returned options.",
        "Mark the single best overall option with isRecommended: true.",
        "If no realistic direct service exists for the requested mode/window, return fewer options or an empty array.",
      ].join(" "),
      prompt: [
        `Origin: ${params.origin}`,
        `Destination: ${params.destination}`,
        `Travel Date: ${params.travelDate}`,
        `Transport Mode: ${modeLabel}`,
        `Passengers: ${params.passengerCount || 1}`,
        windowConstraint,
        "Return up to 4 realistic options ordered by recommendation/departure time.",
      ].join("\n"),
    });

    const filtered = object.options.filter((item) => {
      if (params.transportMode && item.transportMode !== params.transportMode) {
        return false;
      }
      if (params.departureWindowStart && item.departureTime < params.departureWindowStart) {
        return false;
      }
      if (params.departureWindowEnd && item.departureTime > params.departureWindowEnd) {
        return false;
      }
      return true;
    });

    const finalList = filtered.length > 0 ? filtered : object.options;
    const seenIds = new Set<string>();

    const options: TravelOption[] = finalList.map((item, idx) => {
      const sanitizedService = item.serviceNumber
        .trim()
        .replace(/[^A-Za-z0-9-]/g, "");
      let id = `opt_${item.transportMode}_${sanitizedService || idx}_${params.travelDate}`;
      if (seenIds.has(id)) {
        id = `${id}_${idx}`;
      }
      seenIds.add(id);

      return {
        ...item,
        id,
        currency: item.currency || "INR",
        fare: Math.round(item.fare),
        originCode: item.originCode.toUpperCase(),
        destinationCode: item.destinationCode.toUpperCase(),
      };
    });

    if (options.length > 0 && !options.some((opt) => opt.isRecommended)) {
      options[0]!.isRecommended = true;
    }

    return options;
  }

  public async getOptionDetails(
    optionId: string,
    knownOptions: TravelOption[] = [],
  ): Promise<TravelOption | null> {
    const match = knownOptions.find(
      (opt) => opt.id === optionId || opt.serviceNumber === optionId,
    );
    return match ?? null;
  }

  public async calculateFare(
    optionId: string,
    passengerCount: number,
    resolvedOption?: TravelOption,
  ): Promise<{ baseFare: number; taxes: number; totalFare: number }> {
    const option = resolvedOption ?? (await this.getOptionDetails(optionId));
    const count = Math.max(1, passengerCount);
    const unitFare = option ? option.fare : 0;
    const baseFare = unitFare * count;
    const taxes = Math.round(baseFare * 0.05); // 5% GST
    return {
      baseFare,
      taxes,
      totalFare: baseFare + taxes,
    };
  }

  public async initiateBooking(params: {
    organizationId: string;
    travelSessionId: Id<"travelSessions">;
    optionId: string;
    resolvedOption?: TravelOption;
    passengers: Passenger[];
    idempotencyKey: string;
    confirmedByCustomer: boolean;
  }): Promise<BookingResult> {
    // 1. Idempotency Check: Prevent duplicate bookings
    const existing = LiveLLMTravelProvider.cachedBookings.get(
      params.idempotencyKey,
    );
    if (existing) {
      return existing;
    }

    const option =
      params.resolvedOption ?? (await this.getOptionDetails(params.optionId));

    // 2. Consequential Guardrail: Customer MUST explicitly confirm before booking
    if (!params.confirmedByCustomer) {
      return {
        success: false,
        bookingReference: "",
        status: "failed",
        option: option as TravelOption,
        passengers: params.passengers,
        totalFare: 0,
        confirmedAt: 0,
        error:
          "Booking aborted: Explicit customer confirmation is strictly required prior to reservation.",
      };
    }

    // 3. Option Validation against persisted session option
    if (!isValidTravelOption(option) || option.id !== params.optionId) {
      return {
        success: false,
        bookingReference: "",
        status: "failed",
        option: null as any,
        passengers: params.passengers,
        totalFare: 0,
        confirmedAt: 0,
        error: `Selected travel option ${params.optionId} is invalid or has expired.`,
      };
    }

    // 4. Passenger Validation
    if (!params.passengers || params.passengers.length === 0) {
      return {
        success: false,
        bookingReference: "",
        status: "failed",
        option,
        passengers: [],
        totalFare: 0,
        confirmedAt: 0,
        error:
          "At least one passenger with name and details is required to complete booking.",
      };
    }

    // 5. Generate deterministic booking reference (PNR / FL / BUS)
    const prefix =
      option.transportMode === "train"
        ? "PNR"
        : option.transportMode === "flight"
          ? "FL"
          : "BUS";
    const refNum =
      (Math.abs(
        params.idempotencyKey
          .split("")
          .reduce((acc, char) => (acc << 5) - acc + char.charCodeAt(0), 0),
      ) %
        900000) +
      100000;
    const bookingReference = `${prefix}-${option.originCode}-${refNum}`;

    const fareCalculation = await this.calculateFare(
      params.optionId,
      params.passengers.length,
      option,
    );

    const bookingResult: BookingResult = {
      success: true,
      bookingReference,
      status: "confirmed",
      option,
      passengers: params.passengers.map((p, idx) => ({
        ...p,
        seatNumber:
          p.seatNumber || `${String.fromCharCode(65 + (idx % 6))}${idx + 12}`,
        status: "CONFIRMED",
      })),
      totalFare: fareCalculation.totalFare,
      confirmedAt: Date.now(),
    };

    LiveLLMTravelProvider.cachedBookings.set(
      params.idempotencyKey,
      bookingResult,
    );
    return bookingResult;
  }
}

export const travelProvider = new LiveLLMTravelProvider();
