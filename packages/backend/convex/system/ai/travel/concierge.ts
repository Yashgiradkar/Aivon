import { openai } from "@ai-sdk/openai";
import { generateObject } from "ai";
import { z } from "zod";
import { HotelOption, PlaceToVisit, TravelItinerary } from "./types";

const hotelSchema = z.object({
  name: z.string().min(1).max(100),
  area: z.string().min(1).max(80),
  city: z.string().min(1).max(80),
  rating: z.number().min(1).max(5),
  pricePerNight: z.number().positive(),
  currency: z.string().min(3).max(5).default("INR"),
  distanceFromCenter: z.string().min(1).max(40),
  amenities: z.array(z.string()).max(6),
  isRecommended: z.boolean().optional(),
});

const hotelSearchSchema = z.object({
  hotels: z.array(hotelSchema).max(4),
});

const placeSchema = z.object({
  name: z.string().min(1).max(100),
  city: z.string().min(1).max(80),
  category: z.string().min(1).max(40),
  description: z.string().min(1).max(200),
  bestTimeToVisit: z.string().min(1).max(50),
  estimatedDuration: z.string().min(1).max(40),
  entryFee: z.string().min(1).max(40),
});

const placesSearchSchema = z.object({
  places: z.array(placeSchema).max(5),
});

const itinerarySchema = z.object({
  title: z.string().min(1).max(120),
  destination: z.string().min(1).max(80),
  totalDays: z.number().int().min(1).max(7),
  estimatedBudget: z.string().optional(),
  days: z
    .array(
      z.object({
        day: z.number().int().min(1),
        title: z.string().min(1).max(100),
        morning: z.string().min(1).max(240),
        afternoon: z.string().min(1).max(240),
        evening: z.string().min(1).max(240),
        tips: z.string().min(1).max(180),
      }),
    )
    .min(1)
    .max(7),
});

export async function searchNearbyHotels(params: {
  city: string;
  budgetPreference?: string;
  nearLandmark?: string;
  guests?: number;
}): Promise<HotelOption[]> {
  const { object } = await generateObject({
    model: openai("gpt-4o-mini"),
    schema: hotelSearchSchema,
    temperature: 0.25,
    system:
      "You are a hotel recommendation engine for Indian cities. Return up to 4 realistic hotels with real neighborhoods, typical nightly INR prices, ratings (1-5), distance from the city center or station/airport, and key amenities. Mark the single best overall option with isRecommended: true.",
    prompt: [
      `City: ${params.city}`,
      params.nearLandmark ? `Near: ${params.nearLandmark}` : "",
      params.budgetPreference ? `Budget preference: ${params.budgetPreference}` : "",
      `Guests: ${params.guests || 1}`,
      "Provide a balanced mix (e.g., budget, mid-range, boutique/luxury) unless a budget preference is specified.",
    ]
      .filter(Boolean)
      .join("\n"),
  });

  const hotels: HotelOption[] = object.hotels.map((h, idx) => ({
    ...h,
    id: `hotel_${params.city.toLowerCase().replace(/[^a-z0-9]/g, "")}_${idx}`,
    pricePerNight: Math.round(h.pricePerNight),
    rating: Math.round(h.rating * 10) / 10,
    currency: h.currency || "INR",
  }));

  if (hotels.length > 0 && !hotels.some((h) => h.isRecommended)) {
    hotels[0]!.isRecommended = true;
  }

  return hotels;
}

export async function findPlacesToVisit(params: {
  city: string;
  interests?: string;
}): Promise<PlaceToVisit[]> {
  const { object } = await generateObject({
    model: openai("gpt-4o-mini"),
    schema: placesSearchSchema,
    temperature: 0.25,
    system:
      "You are a knowledgeable Indian travel guide. Return up to 5 real, popular places to visit in the requested city with concise descriptions, category (e.g. Heritage, Food, Nature, Shopping, Spiritual, Culture), best time to visit, estimated duration, and approximate entry fee in INR or 'Free'.",
    prompt: [
      `City: ${params.city}`,
      params.interests ? `Traveler interests: ${params.interests}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  });

  return object.places.map((p, idx) => ({
    ...p,
    id: `place_${params.city.toLowerCase().replace(/[^a-z0-9]/g, "")}_${idx}`,
  }));
}

export async function generateTripItinerary(params: {
  destination: string;
  days: number;
  travelDate?: string;
  arrivalTime?: string;
  interests?: string;
  preferredPlaces?: string[];
  hotelName?: string;
}): Promise<TravelItinerary> {
  const clampedDays = Math.min(7, Math.max(1, Math.round(params.days)));

  const { object } = await generateObject({
    model: openai("gpt-4o-mini"),
    schema: itinerarySchema,
    temperature: 0.3,
    system:
      "You are an expert travel planner creating crisp, practical, realistic day-by-day itineraries for Indian cities. Group nearby attractions logically by morning, afternoon, and evening, include local food suggestions, and keep each slot concise and actionable.",
    prompt: [
      `Destination: ${params.destination}`,
      `Duration: ${clampedDays} day(s)`,
      params.travelDate ? `Start date: ${params.travelDate}` : "",
      params.arrivalTime ? `Arrival time on Day 1: ${params.arrivalTime}` : "",
      params.hotelName ? `Base hotel: ${params.hotelName}` : "",
      params.interests ? `Interests: ${params.interests}` : "",
      params.preferredPlaces?.length
        ? `Include these places: ${params.preferredPlaces.join(", ")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
  });

  return {
    ...object,
    totalDays: object.days.length,
  };
}
