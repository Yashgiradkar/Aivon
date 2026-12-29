import { TransportMode, TravelOption } from "./types";

export interface CityCodeMapping {
  name: string;
  iata: string;
  irctc: string;
  aliases: string[];
  railNote?: string;
}

export const CITY_CODE_MAP: CityCodeMapping[] = [
  {
    name: "Nagpur",
    iata: "NAG",
    irctc: "NGP",
    aliases: ["nagpur", "ngp", "nag"],
  },
  {
    name: "Mumbai",
    iata: "BOM",
    irctc: "CSMT",
    aliases: ["mumbai", "bombay", "csmt", "cst", "mmct", "bom", "ltt"],
  },
  {
    name: "Pune",
    iata: "PNQ",
    irctc: "PUNE",
    aliases: ["pune", "poona", "pnq"],
  },
  {
    name: "New Delhi",
    iata: "DEL",
    irctc: "NDLS",
    aliases: ["delhi", "new delhi", "ndls", "dli", "del"],
  },
  {
    name: "Bengaluru",
    iata: "BLR",
    irctc: "SBC",
    aliases: ["bangalore", "bengaluru", "sbc", "blr"],
  },
  {
    name: "Chennai",
    iata: "MAA",
    irctc: "MAS",
    aliases: ["chennai", "madras", "mas", "maa"],
  },
  {
    name: "Hyderabad",
    iata: "HYD",
    irctc: "SC",
    aliases: ["hyderabad", "secunderabad", "sc", "hyb", "hyd"],
  },
  {
    name: "Kolkata",
    iata: "CCU",
    irctc: "HWH",
    aliases: ["kolkata", "calcutta", "howrah", "hwh", "ccu"],
  },
  {
    name: "Ahmedabad",
    iata: "AMD",
    irctc: "ADI",
    aliases: ["ahmedabad", "amdavad", "adi", "amd"],
  },
  {
    name: "Goa",
    iata: "GOI",
    irctc: "MAO",
    aliases: ["goa", "madgaon", "margao", "mao", "goi"],
  },
  {
    name: "Shillong",
    iata: "SHL",
    irctc: "GHY",
    aliases: ["shillong", "shl", "meghalaya"],
    railNote: "Shillong has no railway station; nearest major railhead is Guwahati (GHY), ~100 km away by road.",
  },
  {
    name: "Guwahati",
    iata: "GAU",
    irctc: "GHY",
    aliases: ["guwahati", "ghy", "gau", "kamakhya", "kyq"],
  },
];

export function resolveCityCodes(raw: string): CityCodeMapping | null {
  const clean = raw.trim().toLowerCase();
  for (const entry of CITY_CODE_MAP) {
    if (
      entry.name.toLowerCase() === clean ||
      entry.iata.toLowerCase() === clean ||
      entry.irctc.toLowerCase() === clean ||
      entry.aliases.some((alias) => clean.includes(alias))
    ) {
      return entry;
    }
  }
  return null;
}

export function getDayOfWeekKey(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return "any";
  return ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][parsed.getUTCDay()]!;
}

/**
 * Static JSON fallback snapshots for popular Indian routes.
 * Served seamlessly when RapidAPI quota is exhausted, DUFFEL_API_KEY is unset,
 * or an upstream API times out during demos.
 */
const STATIC_ROUTE_SNAPSHOTS: Record<string, Omit<TravelOption, "id">[]> = {
  "train:NGP:CSMT": [
    {
      transportMode: "train",
      providerName: "Indian Railways",
      serviceNumber: "12106",
      serviceName: "Vidarbha SF Express",
      origin: "Nagpur",
      originCode: "NGP",
      destination: "Mumbai",
      destinationCode: "CSMT",
      departureTime: "17:00",
      arrivalTime: "07:00",
      duration: "14h 00m",
      fare: 1210,
      currency: "INR",
      availableSeats: 48,
      seatClass: "3A (AC 3 Tier)",
      stops: 12,
      isRecommended: true,
      source: "fallback_snapshot",
    },
    {
      transportMode: "train",
      providerName: "Indian Railways",
      serviceNumber: "12290",
      serviceName: "Nagpur–CSMT Duronto Express",
      origin: "Nagpur",
      originCode: "NGP",
      destination: "Mumbai",
      destinationCode: "CSMT",
      departureTime: "20:40",
      arrivalTime: "08:05",
      duration: "11h 25m",
      fare: 1890,
      currency: "INR",
      availableSeats: 19,
      seatClass: "3A (AC 3 Tier)",
      stops: 2,
      source: "fallback_snapshot",
    },
    {
      transportMode: "train",
      providerName: "Indian Railways",
      serviceNumber: "12860",
      serviceName: "Gitanjali Express",
      origin: "Nagpur",
      originCode: "NGP",
      destination: "Mumbai",
      destinationCode: "CSMT",
      departureTime: "07:45",
      arrivalTime: "21:20",
      duration: "13h 35m",
      fare: 1185,
      currency: "INR",
      availableSeats: 34,
      seatClass: "3A (AC 3 Tier)",
      stops: 10,
      source: "fallback_snapshot",
    },
  ],
  "train:CSMT:PUNE": [
    {
      transportMode: "train",
      providerName: "Indian Railways",
      serviceNumber: "12123",
      serviceName: "Deccan Queen Express",
      origin: "Mumbai",
      originCode: "CSMT",
      destination: "Pune",
      destinationCode: "PUNE",
      departureTime: "17:10",
      arrivalTime: "20:25",
      duration: "3h 15m",
      fare: 420,
      currency: "INR",
      availableSeats: 82,
      seatClass: "CC (Chair Car)",
      stops: 2,
      isRecommended: true,
      source: "fallback_snapshot",
    },
    {
      transportMode: "train",
      providerName: "Indian Railways",
      serviceNumber: "22225",
      serviceName: "Solapur Vande Bharat Express",
      origin: "Mumbai",
      originCode: "CSMT",
      destination: "Pune",
      destinationCode: "PUNE",
      departureTime: "16:05",
      arrivalTime: "19:15",
      duration: "3h 10m",
      fare: 735,
      currency: "INR",
      availableSeats: 56,
      seatClass: "CC (Chair Car)",
      stops: 2,
      source: "fallback_snapshot",
    },
  ],
  "train:NDLS:CSMT": [
    {
      transportMode: "train",
      providerName: "Indian Railways",
      serviceNumber: "12952",
      serviceName: "Mumbai Rajdhani Express",
      origin: "New Delhi",
      originCode: "NDLS",
      destination: "Mumbai",
      destinationCode: "CSMT",
      departureTime: "16:55",
      arrivalTime: "08:35",
      duration: "15h 40m",
      fare: 3150,
      currency: "INR",
      availableSeats: 26,
      seatClass: "3A (AC 3 Tier)",
      stops: 5,
      isRecommended: true,
      source: "fallback_snapshot",
    },
  ],
  "train:NDLS:SBC": [
    {
      transportMode: "train",
      providerName: "Indian Railways",
      serviceNumber: "22692",
      serviceName: "Bengaluru Rajdhani Express",
      origin: "New Delhi",
      originCode: "NDLS",
      destination: "Bengaluru",
      destinationCode: "SBC",
      departureTime: "19:50",
      arrivalTime: "05:20",
      duration: "33h 30m",
      fare: 4280,
      currency: "INR",
      availableSeats: 22,
      seatClass: "3A (AC 3 Tier)",
      stops: 10,
      isRecommended: true,
      source: "fallback_snapshot",
    },
  ],
  "flight:NAG:BOM": [
    {
      transportMode: "flight",
      providerName: "IndiGo",
      serviceNumber: "6E-5321",
      serviceName: "IndiGo 6E-5321 (Fallback Snapshot)",
      origin: "Nagpur",
      originCode: "NAG",
      destination: "Mumbai",
      destinationCode: "BOM",
      departureTime: "08:35",
      arrivalTime: "10:15",
      duration: "1h 40m",
      fare: 4650,
      currency: "INR",
      availableSeats: 11,
      seatClass: "Economy",
      stops: 0,
      isRecommended: true,
      baggageAllowance: "15 kg check-in + 7 kg cabin",
      source: "fallback_snapshot",
    },
    {
      transportMode: "flight",
      providerName: "Air India",
      serviceNumber: "AI-628",
      serviceName: "Air India AI-628 (Fallback Snapshot)",
      origin: "Nagpur",
      originCode: "NAG",
      destination: "Mumbai",
      destinationCode: "BOM",
      departureTime: "18:45",
      arrivalTime: "20:20",
      duration: "1h 35m",
      fare: 5290,
      currency: "INR",
      availableSeats: 15,
      seatClass: "Economy",
      stops: 0,
      baggageAllowance: "15 kg check-in + 7 kg cabin",
      source: "fallback_snapshot",
    },
  ],
  "flight:DEL:BLR": [
    {
      transportMode: "flight",
      providerName: "IndiGo",
      serviceNumber: "6E-2104",
      serviceName: "IndiGo 6E-2104 (Fallback Snapshot)",
      origin: "New Delhi",
      originCode: "DEL",
      destination: "Bengaluru",
      destinationCode: "BLR",
      departureTime: "07:15",
      arrivalTime: "10:05",
      duration: "2h 50m",
      fare: 5890,
      currency: "INR",
      availableSeats: 18,
      seatClass: "Economy",
      stops: 0,
      isRecommended: true,
      baggageAllowance: "15 kg check-in + 7 kg cabin",
      source: "fallback_snapshot",
    },
  ],
};

export function getStaticFallbackOptions(params: {
  mode: TransportMode;
  originCode: string;
  destinationCode: string;
  travelDate: string;
}): TravelOption[] {
  const key = `${params.mode}:${params.originCode.toUpperCase()}:${params.destinationCode.toUpperCase()}`;
  const snapshot = STATIC_ROUTE_SNAPSHOTS[key];
  if (!snapshot) return [];

  return snapshot.map((item, idx) => ({
    ...item,
    id: `opt_${item.transportMode}_${item.serviceNumber}_${params.travelDate}_${idx}`,
    source: "fallback_snapshot",
    cached: true,
  }));
}
