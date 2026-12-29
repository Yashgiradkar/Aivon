import { openai } from "@ai-sdk/openai";
import { generateText, tool } from "ai";
import { z } from "zod";
import { Id } from "../../../_generated/dataModel";
import {
  findPlacesToVisit,
  generateTripItinerary,
  searchNearbyHotels,
} from "./concierge";
import {
  executeTravelBooking,
  searchTransportWithCache,
  TravelCacheBridge,
} from "./liveRouter";
import { travelProvider } from "./provider";
import {
  BookingResult,
  HotelOption,
  Passenger,
  PlaceToVisit,
  TravelChatMessage,
  TravelItinerary,
  TravelOption,
  TravelSlots,
  TravelWorkflowState,
} from "./types";

const MAX_HISTORY_MESSAGES = 16;

export interface RunTravelAgentTurnParams {
  organizationId: string;
  sessionId: Id<"travelSessions">;
  spokenText: string;
  currentState: TravelWorkflowState;
  currentSlots: TravelSlots;
  availableOptions: TravelOption[];
  selectedOption?: TravelOption;
  existingHotels: HotelOption[];
  existingPlaces: PlaceToVisit[];
  existingItinerary?: TravelItinerary;
  existingBookingReference?: string;
  conversationHistory: TravelChatMessage[];
  referenceMs: number;
  cache?: TravelCacheBridge;
  persistBooking: (args: {
    option: TravelOption;
    bookingResult: BookingResult;
    travelDate: string;
    idempotencyKey: string;
  }) => Promise<{
    bookingReference: string;
    totalFare: number;
    passengers: Passenger[];
    confirmedAt: number;
  }>;
}

export interface RunTravelAgentTurnResult {
  spokenResponse: string;
  voiceSummary: string;
  nextState: TravelWorkflowState;
  updatedSlots: TravelSlots;
  options: TravelOption[];
  selectedOption?: TravelOption;
  hotels: HotelOption[];
  places: PlaceToVisit[];
  itinerary?: TravelItinerary;
  bookingResult?: BookingResult;
  bookingReference?: string;
  confirmationRequired: boolean;
  suggestedQuickReplies: string[];
  updatedHistory: TravelChatMessage[];
}

function parseAgentTaggedResponse(
  rawText: string,
  fallbackSuggestions: string[],
): {
  chatResponse: string;
  voiceSummary: string;
  suggestions: string[];
} {
  const voiceMatch = rawText.match(/<voice>([\s\S]*?)<\/voice>/i);
  const suggestionsMatch = rawText.match(
    /<suggestions>([\s\S]*?)<\/suggestions>/i,
  );

  const chatResponse = rawText
    .replace(/<voice>[\s\S]*?<\/voice>/gi, "")
    .replace(/<suggestions>[\s\S]*?<\/suggestions>/gi, "")
    .trim();

  const cleanVoice = (voiceMatch?.[1] || "")
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const derivedVoice =
    cleanVoice ||
    chatResponse
      .replace(/[*_`#]/g, "")
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?])\s+/)
      .slice(0, 2)
      .join(" ")
      .trim();

  const rawSuggestions = (suggestionsMatch?.[1] || "")
    .split(/\n|\|/)
    .map((line) => line.replace(/^[-*\d.)\s]+/, "").trim())
    .filter((line) => line.length >= 4 && line.length <= 64)
    .slice(0, 4);

  return {
    chatResponse:
      chatResponse ||
      "I have updated your trip plan. What would you like to do next?",
    voiceSummary:
      derivedVoice || "Your travel update is ready. What would you like to do next?",
    suggestions:
      rawSuggestions.length >= 2 ? rawSuggestions : fallbackSuggestions,
  };
}

function buildQuickReplies(params: {
  nextState: TravelWorkflowState;
  options: TravelOption[];
  hotels: HotelOption[];
  places: PlaceToVisit[];
  itinerary?: TravelItinerary;
  destination?: string;
  bookingReference?: string;
}): string[] {
  const dest = params.destination || "the destination";

  if (params.nextState === "AWAITING_CONFIRMATION") {
    return [
      "Yes, confirm and book the ticket",
      "No, show me another option",
      "Cancel",
    ];
  }

  if (params.nextState === "BOOKED" || params.bookingReference) {
    const replies: string[] = [];
    if (params.hotels.length === 0) {
      replies.push(`Find nearby hotels in ${dest}`);
    }
    if (params.places.length === 0) {
      replies.push(`Places to visit in ${dest}`);
    }
    if (!params.itinerary) {
      replies.push(`Create a 2-day itinerary for ${dest}`);
    }
    replies.push("Plan another trip");
    return replies.slice(0, 4);
  }

  if (params.options.length > 0 && params.nextState === "AWAITING_SELECTION") {
    return [
      "Select option 1",
      params.options.length > 1 ? "Select option 2" : "Check other timings",
      `Places to visit in ${dest}`,
    ];
  }

  // Context-aware fallback whenever a destination has been discussed (hotels/places/itinerary)
  if (
    params.destination ||
    params.hotels.length > 0 ||
    params.places.length > 0 ||
    params.itinerary
  ) {
    const city =
      params.destination ||
      params.hotels[0]?.city ||
      params.places[0]?.city ||
      params.itinerary?.destination ||
      dest;
    const contextual: string[] = [];
    if (!params.itinerary) {
      contextual.push(`Create a 2-day itinerary for ${city}`);
    }
    if (params.hotels.length === 0) {
      contextual.push(`Find nearby hotels in ${city}`);
    } else {
      contextual.push(`Compare top hotels in ${city}`);
    }
    if (params.places.length === 0) {
      contextual.push(`Places to visit in ${city}`);
    } else {
      contextual.push(`Best food & hidden gems in ${city}`);
    }
    contextual.push(`How to reach ${city} by train or flight`);
    return contextual.slice(0, 4);
  }

  return [
    "Travel from Nagpur to Mumbai tomorrow morning",
    "Find flights from Delhi to Mumbai",
    "Places to visit in Pune",
    "Create a 2-day Goa itinerary",
  ];
}

export async function runTravelAgentTurn(
  params: RunTravelAgentTurnParams,
): Promise<RunTravelAgentTurnResult> {
  const todayIso = new Date(params.referenceMs).toISOString().split("T")[0]!;

  // Mutable turn state updated directly by tool executions
  let nextState: TravelWorkflowState = params.currentState;
  const slots: TravelSlots = { ...params.currentSlots };
  let options: TravelOption[] = [...params.availableOptions];
  let selectedOption: TravelOption | undefined = params.selectedOption;
  let hotels: HotelOption[] = [...params.existingHotels];
  let places: PlaceToVisit[] = [...params.existingPlaces];
  let itinerary: TravelItinerary | undefined = params.existingItinerary;
  let bookingResult: BookingResult | undefined;
  let bookingReference: string | undefined = params.existingBookingReference;
  let confirmationRequired =
    params.currentState === "AWAITING_CONFIRMATION" && Boolean(selectedOption);

  const systemPrompt = [
    "You are Aivon, a friendly, concise, fully agentic AI Travel Concierge for Indian domestic travel.",
    `Today's date is ${todayIso}. Resolve relative dates like 'tomorrow', 'next Friday', etc. into YYYY-MM-DD format yourself.`,
    "",
    "CURRENT SESSION STATE:",
    `- Workflow state: ${params.currentState}`,
    `- Known slots: ${JSON.stringify(slots)}`,
    `- Available transport options count: ${options.length}${options.length > 0 ? ` (${options.map((o, i) => `#${i + 1}: ${o.serviceName} ${o.departureTime} ₹${o.fare} [${o.id}]`).join("; ")})` : ""}`,
    `- Selected option: ${selectedOption ? `${selectedOption.serviceName} (${selectedOption.departureTime}, ₹${selectedOption.fare}, id=${selectedOption.id})` : "none"}`,
    `- Existing booking reference: ${bookingReference || "none"}`,
    `- Hotels loaded: ${hotels.length}`,
    `- Places loaded: ${places.length}`,
    `- Itinerary loaded: ${itinerary ? `${itinerary.title} (${itinerary.totalDays} days)` : "none"}`,
    "",
    "AGENTIC RULES:",
    "1. When the user wants to travel and you have origin, destination, and travel date, call `search_transport` immediately (omit `transportMode` if the user has no preference).",
    "2. If origin, destination, or travel date is missing, ask a brief clarifying question instead of guessing.",
    "3. When the user picks an option (e.g., 'first one', 'option 2', or by name), call `select_travel_option` and clearly state the departure time, service name, and total fare (including 5% GST) and ask for explicit confirmation to book.",
    "4. CRITICAL SAFETY RULE: ONLY call `book_ticket` when the user has explicitly confirmed they want to book the selected ticket (e.g., 'yes', 'confirm', 'go ahead', 'book it'). Never book without explicit confirmation.",
    "5. After `book_ticket` succeeds, congratulate the user with their booking reference and total fare, AND proactively ask if they would like to:",
    "   - Book a nearby hotel at their destination",
    "   - See places to visit nearby",
    "   - Create a day-by-day itinerary for the trip",
    "   - Or do another task / plan another trip.",
    "6. Whenever the user asks for hotels, places to visit, or an itinerary (even before or after booking), call `search_hotels`, `find_places_to_visit`, or `create_itinerary` right away.",
    "7. Keep the chat reply clear, concise, and factual. Avoid raw markdown asterisks spam.",
    "8. NEVER invent or fabricate flight numbers, train numbers, stations, bus services, distances, durations, or fares. Be extra careful with geography: e.g., Shillong has NO railway station (nearest major railhead is Guwahati GHY, ~100 km away). Do NOT guess distances to other stations (like NJP or Rangiya) unless verified. If `search_transport` returns `count: 0`, clearly share the `notice` and offer to help with places to visit, nearby hotels, or an itinerary instead.",
    "9. End EVERY response with two compact tags (never mention these tags to the user):",
    "   <voice>A natural 1–2 sentence spoken summary with NO markdown, NO lists, NO station codes in parentheses.</voice>",
    "   <suggestions>3 short, context-specific follow-up prompts tailored to what the user just asked, separated by `|`</suggestions>",
  ].join("\n");

  const recentHistory = params.conversationHistory.slice(-MAX_HISTORY_MESSAGES);
  const messages = [
    ...recentHistory.map((m) => ({ role: m.role, content: m.content })),
    { role: "user" as const, content: params.spokenText },
  ];

  const result = await generateText({
    model: openai("gpt-4o-mini"),
    system: systemPrompt,
    messages,
    maxSteps: 5,
    temperature: 0.3,
    tools: {
      search_transport: tool({
        description:
          "Search for trains, flights, or buses between two Indian cities for a specific date using live LLM schedule estimation.",
        parameters: z.object({
          origin: z.string().min(2).describe("Origin city name, e.g. Nagpur"),
          destination: z
            .string()
            .min(2)
            .describe("Destination city name, e.g. Mumbai"),
          travelDate: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .describe("ISO date YYYY-MM-DD"),
          transportMode: z
            .enum(["train", "flight", "bus", "any"])
            .optional()
            .describe("Optional preferred mode of transport. Omit or pass 'any' when unspecified."),
          departureWindowStart: z
            .string()
            .regex(/^\d{2}:\d{2}$/)
            .optional()
            .describe("Optional earliest departure HH:MM"),
          departureWindowEnd: z
            .string()
            .regex(/^\d{2}:\d{2}$/)
            .optional()
            .describe("Optional latest departure HH:MM"),
          passengerCount: z
            .number()
            .int()
            .min(1)
            .max(6)
            .optional()
            .describe("Number of passengers (default 1)"),
        }),
        execute: async (input) => {
          const normalizedMode =
            input.transportMode && input.transportMode !== "any"
              ? input.transportMode
              : undefined;

          const searchResult = await searchTransportWithCache(
            {
              origin: input.origin,
              destination: input.destination,
              travelDate: input.travelDate,
              transportMode: normalizedMode,
              departureWindowStart: input.departureWindowStart,
              departureWindowEnd: input.departureWindowEnd,
              passengerCount: input.passengerCount || slots.passengerCount || 1,
            },
            params.cache,
          );
          const found = searchResult.options;

          slots.origin = input.origin;
          slots.destination = input.destination;
          slots.travelDate = input.travelDate;
          if (normalizedMode) slots.transportMode = normalizedMode;
          if (input.departureWindowStart)
            slots.departureWindowStart = input.departureWindowStart;
          if (input.departureWindowEnd)
            slots.departureWindowEnd = input.departureWindowEnd;
          slots.passengerCount = input.passengerCount || slots.passengerCount || 1;
          if (found[0]) {
            slots.originCode = found[0].originCode;
            slots.destinationCode = found[0].destinationCode;
          }

          options = found;
          selectedOption = undefined;
          confirmationRequired = false;
          nextState = found.length > 0 ? "AWAITING_SELECTION" : "CLARIFYING";

          return {
            source: searchResult.source,
            cached: searchResult.cached,
            notice: searchResult.notice,
            count: found.length,
            options: found.map((o, idx) => ({
              optionNumber: idx + 1,
              id: o.id,
              mode: o.transportMode,
              serviceName: o.serviceName,
              providerName: o.providerName,
              departureTime: o.departureTime,
              arrivalTime: o.arrivalTime,
              duration: o.duration,
              fare: o.fare,
              currency: o.currency,
              seatClass: o.seatClass,
              availableSeats: o.availableSeats,
              baggageAllowance: o.baggageAllowance,
              source: o.source,
              isRecommended: o.isRecommended,
            })),
          };
        },
      }),

      select_travel_option: tool({
        description:
          "Select one of the currently displayed transport options and prepare the fare summary for customer confirmation.",
        parameters: z.object({
          optionNumber: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe("1-based option index shown to the user"),
          optionId: z.string().optional().describe("Exact option ID if known"),
          serviceName: z
            .string()
            .optional()
            .describe("Service name mentioned by the user"),
        }),
        execute: async (input) => {
          if (options.length === 0) {
            return {
              success: false,
              error: "No travel options are currently available to select.",
            };
          }

          let chosen: TravelOption | undefined;
          if (input.optionNumber && options[input.optionNumber - 1]) {
            chosen = options[input.optionNumber - 1];
          } else if (input.optionId) {
            chosen = options.find((o) => o.id === input.optionId);
          } else if (input.serviceName) {
            const needle = input.serviceName.toLowerCase();
            chosen = options.find((o) =>
              o.serviceName.toLowerCase().includes(needle),
            );
          }

          if (!chosen) {
            return {
              success: false,
              error: "Could not match that option. Ask the user to pick by number.",
            };
          }

          selectedOption = chosen;
          slots.selectedOptionId = chosen.id;
          confirmationRequired = true;
          nextState = "AWAITING_CONFIRMATION";

          const passengerCount = slots.passengerCount || 1;
          const fare = await travelProvider.calculateFare(
            chosen.id,
            passengerCount,
            chosen,
          );

          return {
            success: true,
            selected: {
              serviceName: chosen.serviceName,
              mode: chosen.transportMode,
              origin: chosen.origin,
              destination: chosen.destination,
              departureTime: chosen.departureTime,
              arrivalTime: chosen.arrivalTime,
              seatClass: chosen.seatClass,
            },
            passengerCount,
            baseFare: fare.baseFare,
            taxesGst5Percent: fare.taxes,
            totalFare: fare.totalFare,
            currency: chosen.currency,
          };
        },
      }),

      book_ticket: tool({
        description:
          "Book the currently selected transport ticket. ONLY invoke when the customer has explicitly confirmed booking.",
        parameters: z.object({
          confirmedByCustomer: z
            .boolean()
            .describe("Must be true only after explicit customer confirmation"),
          passengerName: z
            .string()
            .optional()
            .describe("Primary passenger name if provided"),
          passengerAge: z.number().int().min(1).max(120).optional(),
          passengerGender: z.string().optional(),
        }),
        execute: async (input) => {
          if (!input.confirmedByCustomer) {
            return {
              success: false,
              error: "Explicit customer confirmation is required before booking.",
            };
          }

          if (!selectedOption) {
            return {
              success: false,
              error:
                "No option is selected yet. Ask the user to choose an option first.",
            };
          }

          const passengers: Passenger[] = [
            {
              name: input.passengerName?.trim() || "Primary Passenger",
              age: input.passengerAge || 28,
              gender: input.passengerGender?.trim() || "Not specified",
            },
          ];

          const idempotencyKey = `${params.organizationId}:agent_${params.sessionId}_${selectedOption.id}`;
          const providerResult = await executeTravelBooking({
            organizationId: params.organizationId,
            travelSessionId: params.sessionId,
            option: selectedOption,
            passengers,
            idempotencyKey,
            confirmedByCustomer: true,
          });

          if (!providerResult.success) {
            return {
              success: false,
              error: providerResult.error || "Booking failed.",
            };
          }

          const travelDate = slots.travelDate || todayIso;
          const persisted = await params.persistBooking({
            option: selectedOption,
            bookingResult: providerResult,
            travelDate,
            idempotencyKey,
          });

          bookingResult = {
            ...providerResult,
            bookingReference: persisted.bookingReference,
            totalFare: persisted.totalFare,
            passengers: persisted.passengers,
            confirmedAt: persisted.confirmedAt,
          };
          bookingReference = persisted.bookingReference;
          confirmationRequired = false;
          nextState = "BOOKED";

          return {
            success: true,
            bookingReference: persisted.bookingReference,
            serviceName: selectedOption.serviceName,
            origin: selectedOption.origin,
            destination: selectedOption.destination,
            travelDate,
            departureTime: selectedOption.departureTime,
            totalFare: persisted.totalFare,
            currency: selectedOption.currency,
            nextStepSuggestions: [
              `Search nearby hotels in ${selectedOption.destination}`,
              `Discover places to visit in ${selectedOption.destination}`,
              `Create a day-by-day itinerary for ${selectedOption.destination}`,
              "Plan another trip or task",
            ],
          };
        },
      }),

      search_hotels: tool({
        description:
          "Find nearby hotels in the destination city (budget, mid-range, or luxury).",
        parameters: z.object({
          city: z.string().min(2).describe("City to search hotels in"),
          budgetPreference: z
            .string()
            .optional()
            .describe("e.g., budget under 3000, mid-range, luxury"),
          nearLandmark: z
            .string()
            .optional()
            .describe("Optional landmark, station, or airport"),
          guests: z.number().int().min(1).max(6).optional(),
        }),
        execute: async (input) => {
          const found = await searchNearbyHotels({
            city: input.city,
            budgetPreference: input.budgetPreference,
            nearLandmark: input.nearLandmark,
            guests: input.guests || slots.passengerCount || 1,
          });
          hotels = found;
          if (!slots.destination) slots.destination = input.city;

          return {
            city: input.city,
            count: found.length,
            hotels: found.map((h) => ({
              name: h.name,
              area: h.area,
              rating: h.rating,
              pricePerNight: h.pricePerNight,
              currency: h.currency,
              distanceFromCenter: h.distanceFromCenter,
              isRecommended: h.isRecommended,
            })),
          };
        },
      }),

      find_places_to_visit: tool({
        description:
          "Find popular attractions, heritage sites, food spots, and places to visit in a city.",
        parameters: z.object({
          city: z.string().min(2).describe("City name"),
          interests: z
            .string()
            .optional()
            .describe("e.g. beaches, heritage, food, shopping, nightlife"),
        }),
        execute: async (input) => {
          const found = await findPlacesToVisit({
            city: input.city,
            interests: input.interests,
          });
          places = found;
          if (!slots.destination) slots.destination = input.city;

          return {
            city: input.city,
            count: found.length,
            places: found.map((p) => ({
              name: p.name,
              category: p.category,
              bestTimeToVisit: p.bestTimeToVisit,
              estimatedDuration: p.estimatedDuration,
              entryFee: p.entryFee,
            })),
          };
        },
      }),

      create_itinerary: tool({
        description:
          "Create a structured day-by-day trip itinerary incorporating destination, arrival time, hotel, and places to visit.",
        parameters: z.object({
          destination: z.string().min(2).describe("Destination city"),
          days: z
            .number()
            .int()
            .min(1)
            .max(7)
            .default(2)
            .describe("Number of days for the itinerary"),
          interests: z.string().optional(),
          hotelName: z.string().optional(),
        }),
        execute: async (input) => {
          const plan = await generateTripItinerary({
            destination: input.destination,
            days: input.days,
            travelDate: slots.travelDate,
            arrivalTime: selectedOption?.arrivalTime,
            interests: input.interests,
            preferredPlaces: places.map((p) => p.name),
            hotelName:
              input.hotelName ||
              hotels.find((h) => h.isRecommended)?.name ||
              hotels[0]?.name,
          });
          itinerary = plan;
          if (!slots.destination) slots.destination = input.destination;

          return {
            title: plan.title,
            totalDays: plan.totalDays,
            estimatedBudget: plan.estimatedBudget,
            daysSummary: plan.days.map((d) => `Day ${d.day}: ${d.title}`),
          };
        },
      }),
    },
  });

  const fallbackSuggestions = buildQuickReplies({
    nextState,
    options,
    hotels,
    places,
    itinerary,
    destination:
      slots.destination ||
      selectedOption?.destination ||
      hotels[0]?.city ||
      places[0]?.city ||
      itinerary?.destination,
    bookingReference,
  });

  const parsed = parseAgentTaggedResponse(result.text, fallbackSuggestions);
  const spokenResponse = parsed.chatResponse;
  const voiceSummary = parsed.voiceSummary;
  const suggestedQuickReplies = parsed.suggestions;

  const updatedHistory: TravelChatMessage[] = [
    ...recentHistory,
    { role: "user" as const, content: params.spokenText },
    { role: "assistant" as const, content: spokenResponse },
  ].slice(-MAX_HISTORY_MESSAGES);

  return {
    spokenResponse,
    voiceSummary,
    nextState,
    updatedSlots: slots,
    options,
    selectedOption,
    hotels,
    places,
    itinerary,
    bookingResult,
    bookingReference,
    confirmationRequired,
    suggestedQuickReplies,
    updatedHistory,
  };
}
