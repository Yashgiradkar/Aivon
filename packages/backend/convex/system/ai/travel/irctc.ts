import { TravelOption } from "./types";

const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_RAPIDAPI_HOST = "irctc1.p.rapidapi.com";

/**
 * Queries RapidAPI IRCTC wrapper (`GET /api/v3/trainBetweenStations`).
 * Returns null when RAPIDAPI_KEY is unset, quota is exhausted (429), or request fails,
 * allowing the caller to fall back cleanly to cached/static route snapshots.
 */
export async function searchIrctcTrains(params: {
  fromStationCode: string;
  toStationCode: string;
  travelDate: string; // YYYY-MM-DD
}): Promise<TravelOption[] | null> {
  const apiKey = process.env.RAPIDAPI_KEY?.trim();
  if (!apiKey) return null;

  const host = process.env.RAPIDAPI_IRCTC_HOST?.trim() || DEFAULT_RAPIDAPI_HOST;
  const url = `https://${host}/api/v3/trainBetweenStations?fromStationCode=${encodeURIComponent(
    params.fromStationCode.toUpperCase(),
  )}&toStationCode=${encodeURIComponent(
    params.toStationCode.toUpperCase(),
  )}&dateOfJourney=${encodeURIComponent(params.travelDate)}`;

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "x-rapidapi-key": apiKey,
        "x-rapidapi-host": host,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      console.warn(
        `RapidAPI IRCTC returned ${response.status} for ${params.fromStationCode}->${params.toStationCode}`,
      );
      return null;
    }

    const json: any = await response.json();
    const trains: any[] = Array.isArray(json?.data) ? json.data : [];
    if (trains.length === 0) return [];

    return trains.slice(0, 5).map((train, idx) => {
      const classes: string[] = Array.isArray(train.class_type)
        ? train.class_type
        : [];
      const primaryClass = classes.includes("3A")
        ? "3A (AC 3 Tier)"
        : classes.includes("CC")
          ? "CC (Chair Car)"
          : classes[0] || "3A";

      const durationHours = parseDurationHours(train.duration);
      const estimatedFare = estimateIndianRailFare(durationHours, primaryClass);

      return {
        id: `irctc_${train.train_number}_${params.travelDate}_${idx}`,
        transportMode: "train",
        providerName: "Indian Railways (IRCTC)",
        serviceNumber: String(train.train_number || idx),
        serviceName: String(train.train_name || `Train ${train.train_number}`),
        origin: String(train.from_station_name || params.fromStationCode),
        originCode: String(train.from || params.fromStationCode).toUpperCase(),
        destination: String(train.to_station_name || params.toStationCode),
        destinationCode: String(train.to || params.toStationCode).toUpperCase(),
        departureTime: String(train.from_std || "00:00").slice(0, 5),
        arrivalTime: String(train.to_sta || "00:00").slice(0, 5),
        duration: String(train.duration || "N/A"),
        fare: estimatedFare,
        currency: "INR",
        availableSeats: 24,
        seatClass: primaryClass,
        stops: Array.isArray(train.halts) ? train.halts.length : 4,
        isRecommended: idx === 0,
        source: "rapidapi_irctc",
        cached: false,
      };
    });
  } catch (err) {
    console.warn("RapidAPI IRCTC fetch error:", err);
    return null;
  }
}

function parseDurationHours(raw: string | undefined): number {
  if (!raw) return 6;
  const h = Number(raw.match(/(\d+)\s*[:hH]/)?.[1] ?? 0);
  const m = Number(raw.match(/[:hH]\s*(\d+)/)?.[1] ?? 0);
  const total = h + m / 60;
  return total > 0 ? total : 6;
}

function estimateIndianRailFare(hours: number, seatClass: string): number {
  const ratePerHour = seatClass.includes("2A")
    ? 220
    : seatClass.includes("CC")
      ? 140
      : seatClass.includes("SL")
        ? 60
        : 155; // 3A default
  return Math.max(250, Math.round((hours * ratePerHour) / 5) * 5);
}

/**
 * Generates a realistic 10-digit Indian Railways style PNR and coach/berth number
 * for the local mock booking engine.
 */
export function generateMockTrainBookingDetails(seed: string): {
  pnr: string;
  coachBerth: string;
} {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const prefix = [2, 4, 6, 8][hash % 4]!;
  const nineDigits = String(hash % 1_000_000_000).padStart(9, "0");
  const coachNumber = (hash % 5) + 1;
  const berthNumber = (hash % 64) + 1;
  return {
    pnr: `${prefix}${nineDigits}`,
    coachBerth: `B${coachNumber}-${berthNumber}`,
  };
}
