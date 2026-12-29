import { Passenger, TravelOption } from "./types";

const DUFFEL_BASE_URL = "https://api.duffel.com";
const DUFFEL_VERSION = "v2";
const REQUEST_TIMEOUT_MS = 10_000;

export interface DuffelSeatOption {
  designator: string; // e.g. "12A"
  available: boolean;
  cabinClass?: string;
  extraFee?: string;
  currency?: string;
}

function getDuffelHeaders(): Record<string, string> | null {
  const token = process.env.DUFFEL_API_KEY?.trim();
  if (!token) return null;
  return {
    Authorization: `Bearer ${token}`,
    "Duffel-Version": DUFFEL_VERSION,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

function extractTime(isoDateTime: string | undefined): string {
  if (!isoDateTime) return "00:00";
  const match = isoDateTime.match(/T(\d{2}:\d{2})/);
  return match?.[1] || "00:00";
}

function formatIsoDuration(duration: string | undefined): string {
  if (!duration) return "N/A";
  const hours = duration.match(/(\d+)H/)?.[1];
  const mins = duration.match(/(\d+)M/)?.[1];
  if (hours && mins) return `${hours}h ${mins}m`;
  if (hours) return `${hours}h`;
  if (mins) return `${mins}m`;
  return duration;
}

/**
 * Search Duffel Sandbox offers (POST /air/offer_requests?return_offers=true).
 * Single bounded request with 10s timeout and zero retry loops.
 */
export async function searchDuffelOffers(params: {
  originIata: string;
  destinationIata: string;
  travelDate: string;
  passengerCount: number;
  cabinClass?: "economy" | "premium_economy" | "business" | "first";
}): Promise<TravelOption[] | null> {
  const headers = getDuffelHeaders();
  if (!headers) return null;

  try {
    const count = Math.min(6, Math.max(1, params.passengerCount || 1));
    const response = await fetch(
      `${DUFFEL_BASE_URL}/air/offer_requests?return_offers=true`,
      {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        body: JSON.stringify({
          data: {
            slices: [
              {
                origin: params.originIata.toUpperCase(),
                destination: params.destinationIata.toUpperCase(),
                departure_date: params.travelDate,
              },
            ],
            passengers: Array.from({ length: count }, () => ({ type: "adult" })),
            cabin_class: params.cabinClass || "economy",
          },
        }),
      },
    );

    if (!response.ok) {
      console.warn(`Duffel offer_requests failed with ${response.status}`);
      return null;
    }

    const json: any = await response.json();
    const rawOffers: any[] = json?.data?.offers || [];
    if (rawOffers.length === 0) return [];

    const options: TravelOption[] = rawOffers.slice(0, 5).map((offer, idx) => {
      const slice = offer.slices?.[0];
      const segments: any[] = slice?.segments || [];
      const firstSeg = segments[0];
      const lastSeg = segments[segments.length - 1];
      const carrierName =
        offer.owner?.name || firstSeg?.operating_carrier?.name || "Airline";
      const carrierCode =
        firstSeg?.marketing_carrier?.iata_code ||
        offer.owner?.iata_code ||
        "FL";
      const flightNumber = firstSeg?.marketing_carrier_flight_number || `${idx}`;
      const serviceNumber = `${carrierCode}-${flightNumber}`;
      const baggage = firstSeg?.passengers?.[0]?.baggages?.[0];
      const baggageLabel = baggage
        ? `${baggage.quantity}x ${baggage.type.replace("_", " ")}`
        : "Standard cabin baggage";

      return {
        id: `duffel_${offer.id}`,
        externalOfferId: offer.id,
        transportMode: "flight",
        providerName: carrierName,
        serviceNumber,
        serviceName: `${carrierName} ${serviceNumber}`,
        origin: firstSeg?.origin?.city_name || firstSeg?.origin?.name || params.originIata,
        originCode: firstSeg?.origin?.iata_code || params.originIata,
        destination:
          lastSeg?.destination?.city_name ||
          lastSeg?.destination?.name ||
          params.destinationIata,
        destinationCode: lastSeg?.destination?.iata_code || params.destinationIata,
        departureTime: extractTime(firstSeg?.departing_at),
        arrivalTime: extractTime(lastSeg?.arriving_at),
        duration: formatIsoDuration(slice?.duration),
        fare: Math.round(Number(offer.total_amount || 0)),
        currency: offer.total_currency || "INR",
        availableSeats: 9,
        seatClass: (params.cabinClass || "economy").replace("_", " "),
        stops: Math.max(0, segments.length - 1),
        isRecommended: idx === 0,
        baggageAllowance: baggageLabel,
        source: "duffel_sandbox",
        cached: false,
      };
    });

    return options;
  } catch (err) {
    console.warn("Duffel search error:", err);
    return null;
  }
}

/**
 * Fetch interactive seat map for a Duffel offer (GET /air/seat_maps?offer_id=...).
 */
export async function getDuffelSeatMap(
  offerId: string,
): Promise<DuffelSeatOption[] | null> {
  const headers = getDuffelHeaders();
  if (!headers || !offerId) return null;

  try {
    const cleanOfferId = offerId.replace(/^duffel_/, "");
    const response = await fetch(
      `${DUFFEL_BASE_URL}/air/seat_maps?offer_id=${encodeURIComponent(cleanOfferId)}`,
      {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      console.warn(`Duffel seat_maps failed with ${response.status}`);
      return null;
    }

    const json: any = await response.json();
    const seats: DuffelSeatOption[] = [];

    for (const map of json?.data || []) {
      for (const cabin of map?.cabins || []) {
        for (const row of cabin?.rows || []) {
          for (const section of row?.sections || []) {
            for (const element of section?.elements || []) {
              if (element?.type === "seat" && element?.designator) {
                const availableService = element.available_services?.[0];
                seats.push({
                  designator: element.designator,
                  available: Boolean(availableService),
                  cabinClass: cabin?.cabin_class,
                  extraFee: availableService?.total_amount,
                  currency: availableService?.total_currency,
                });
                if (seats.length >= 24) return seats;
              }
            }
          }
        }
      }
    }

    return seats;
  } catch (err) {
    console.warn("Duffel seat map error:", err);
    return null;
  }
}

/**
 * Create a simulated booking order in Duffel Sandbox using balance payment.
 */
export async function createDuffelSandboxOrder(params: {
  offerId: string;
  amount: string;
  currency: string;
  passengers: Passenger[];
}): Promise<{
  success: boolean;
  bookingReference?: string;
  error?: string;
}> {
  const headers = getDuffelHeaders();
  if (!headers) {
    return {
      success: false,
      error: "DUFFEL_API_KEY is not configured.",
    };
  }

  try {
    const cleanOfferId = params.offerId.replace(/^duffel_/, "");
    // Retrieve offer to get exact Duffel passenger IDs and live total amount
    const offerRes = await fetch(
      `${DUFFEL_BASE_URL}/air/offers/${encodeURIComponent(cleanOfferId)}`,
      {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    if (!offerRes.ok) {
      return {
        success: false,
        error: `Duffel offer lookup failed (${offerRes.status})`,
      };
    }

    const offerJson: any = await offerRes.json();
    const offerData = offerJson?.data;
    const offerPassengers: any[] = offerData?.passengers || [];

    const orderPassengers = offerPassengers.map((op, idx) => {
      const p = params.passengers[idx] || params.passengers[0];
      const parts = (p?.name || "Traveler Guest").trim().split(/\s+/);
      const givenName = parts[0] || "Traveler";
      const familyName = parts.slice(1).join(" ") || "Guest";
      const genderCode = p?.gender?.toLowerCase().startsWith("f") ? "f" : "m";

      return {
        id: op.id,
        title: genderCode === "f" ? "ms" : "mr",
        gender: genderCode,
        given_name: givenName,
        family_name: familyName,
        born_on: "1995-05-15",
        email: "demo.traveler@aivon.app",
        phone_number: "+919876543210",
      };
    });

    const orderRes = await fetch(`${DUFFEL_BASE_URL}/air/orders`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      body: JSON.stringify({
        data: {
          type: "instant",
          selected_offers: [cleanOfferId],
          payments: [
            {
              type: "balance",
              amount: offerData?.total_amount || params.amount,
              currency: offerData?.total_currency || params.currency,
            },
          ],
          passengers: orderPassengers,
        },
      }),
    });

    if (!orderRes.ok) {
      const errBody = await orderRes.text();
      console.warn("Duffel order error:", orderRes.status, errBody);
      return {
        success: false,
        error: `Duffel order creation failed (${orderRes.status})`,
      };
    }

    const orderJson: any = await orderRes.json();
    const bookingRef =
      orderJson?.data?.booking_reference || orderJson?.data?.id;
    return {
      success: Boolean(bookingRef),
      bookingReference: bookingRef,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "Duffel order error",
    };
  }
}
