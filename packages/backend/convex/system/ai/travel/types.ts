import { Id } from "../../../_generated/dataModel";

export type TransportMode = "train" | "flight" | "bus";

export type TravelWorkflowState =
  | "GREETING"
  | "COLLECTING_REQUIREMENTS"
  | "CLARIFYING"
  | "SEARCHING"
  | "PRESENTING_OPTIONS"
  | "AWAITING_SELECTION"
  | "COLLECTING_PASSENGER_DETAILS"
  | "AWAITING_CONFIRMATION"
  | "EXECUTING_BOOKING"
  | "BOOKED"
  | "CANCELLED"
  | "FAILED";

export interface Passenger {
  name: string;
  age?: number;
  gender?: string;
  seatNumber?: string;
  status?: string;
}

export interface TravelSlots {
  transportMode?: TransportMode;
  origin?: string;
  originCode?: string;
  destination?: string;
  destinationCode?: string;
  travelDate?: string; // YYYY-MM-DD
  departureWindowStart?: string; // HH:MM
  departureWindowEnd?: string; // HH:MM
  passengerCount?: number;
  passengers?: Passenger[];
  selectedOptionId?: string;
  preference?: string;
}

export type TravelDataSource =
  | "duffel_sandbox"
  | "rapidapi_irctc"
  | "fallback_snapshot"
  | "llm_estimate";

export interface TravelOption {
  id: string;
  transportMode: TransportMode;
  providerName: string;
  serviceNumber: string;
  serviceName: string;
  origin: string;
  originCode: string;
  destination: string;
  destinationCode: string;
  departureTime: string; // HH:MM
  arrivalTime: string; // HH:MM
  duration: string;
  fare: number;
  currency: string;
  availableSeats: number;
  seatClass: string;
  stops: number;
  isRecommended?: boolean;
  source?: TravelDataSource;
  externalOfferId?: string;
  cached?: boolean;
  baggageAllowance?: string;
}

export interface TravelSearchParams {
  origin: string;
  destination: string;
  travelDate: string;
  transportMode?: TransportMode;
  departureWindowStart?: string;
  departureWindowEnd?: string;
  passengerCount?: number;
}

export interface BookingResult {
  success: boolean;
  bookingReference: string;
  status: "confirmed" | "pending" | "cancelled" | "failed";
  option: TravelOption;
  passengers: Passenger[];
  totalFare: number;
  confirmedAt: number;
  error?: string;
}

export interface TravelProviderInterface {
  search(params: TravelSearchParams): Promise<TravelOption[]>;
  getOptionDetails(optionId: string, knownOptions?: TravelOption[]): Promise<TravelOption | null>;
  calculateFare(
    optionId: string,
    passengerCount: number,
    resolvedOption?: TravelOption,
  ): Promise<{ baseFare: number; taxes: number; totalFare: number }>;
  initiateBooking(params: {
    organizationId: string;
    travelSessionId: Id<"travelSessions">;
    optionId: string;
    resolvedOption?: TravelOption;
    passengers: Passenger[];
    idempotencyKey: string;
    confirmedByCustomer: boolean;
  }): Promise<BookingResult>;
}

export interface TravelTurnResult {
  spokenResponse: string;
  nextState: TravelWorkflowState;
  updatedSlots: TravelSlots;
  options?: TravelOption[];
  selectedOption?: TravelOption;
  confirmationRequired: boolean;
  bookingResult?: BookingResult;
  suggestedQuickReplies?: string[];
  hotels?: HotelOption[];
  places?: PlaceToVisit[];
  itinerary?: TravelItinerary;
}

export interface HotelOption {
  id: string;
  name: string;
  area: string;
  city: string;
  rating: number;
  pricePerNight: number;
  currency: string;
  distanceFromCenter: string;
  amenities: string[];
  isRecommended?: boolean;
}

export interface PlaceToVisit {
  id: string;
  name: string;
  city: string;
  category: string;
  description: string;
  bestTimeToVisit: string;
  estimatedDuration: string;
  entryFee: string;
}

export interface ItineraryDay {
  day: number;
  title: string;
  morning: string;
  afternoon: string;
  evening: string;
  tips: string;
}

export interface TravelItinerary {
  title: string;
  destination: string;
  totalDays: number;
  estimatedBudget?: string;
  days: ItineraryDay[];
}

export interface TravelChatMessage {
  role: "user" | "assistant";
  content: string;
}
