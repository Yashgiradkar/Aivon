"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@workspace/backend/_generated/api";
import {
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Sparkles,
  Train,
  Plane,
  Bus,
  Clock,
  Calendar,
  MapPin,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  RotateCcw,
  Send,
  Square,
  ShieldCheck,
  Luggage,
  Users,
  Compass,
  Hotel,
  Star,
  Landmark,
  CalendarDays,
  History,
  Plus,
  X,
} from "lucide-react";

export type VoiceState =
  "idle" | "listening" | "processing" | "speaking" | "muted" | "error";

interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: string;
  suggestions?: string[];
}

type WorkspaceTab = "transport" | "hotels" | "places" | "itinerary";

export default function TravelVoiceAgentPage() {
  // Convex mutations & queries
  const createOrGetSession = useMutation(api.public.travel.createOrGetSession);
  const processSpokenTurn = useAction(api.public.travel.processSpokenTurn);
  const confirmBookingMutation = useMutation(api.public.travel.confirmBooking);
  const cancelSessionMutation = useMutation(api.public.travel.cancelSession);
  const availableLocations = useQuery(api.public.travel.getAvailableLocations);

  // Session state
  const [sessionToken, setSessionToken] = useState<string>("");
  const [workflowState, setWorkflowState] = useState<string>("GREETING");
  const [messages, setMessages] = useState<Message[]>([]);
  const [liveTranscript, setLiveTranscript] = useState<string>("");
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [textInput, setTextInput] = useState<string>("");
  const [showHistory, setShowHistory] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("transport");

  const travelOrgId =
    process.env.NEXT_PUBLIC_TRAVEL_ORGANIZATION_ID ||
    process.env.NEXT_PUBLIC_DEMO_ORGANIZATION_ID ||
    "";
  const sessionHistory = useQuery(
    api.public.travel.listSessions,
    travelOrgId ? { organizationId: travelOrgId, limit: 20 } : "skip",
  );

  // Travel Data
  const [options, setOptions] = useState<any[]>([]);
  const [selectedOption, setSelectedOption] = useState<any | null>(null);
  const [travelSlots, setTravelSlots] = useState<any>({});
  const [hotels, setHotels] = useState<any[]>([]);
  const [places, setPlaces] = useState<any[]>([]);
  const [itinerary, setItinerary] = useState<any | null>(null);
  const [confirmationRequired, setConfirmationRequired] =
    useState<boolean>(false);
  const [bookingConfirmed, setBookingConfirmed] = useState<any | null>(null);
  const [quickReplies, setQuickReplies] = useState<string[]>([
    "Travel from Nagpur to Mumbai tomorrow morning",
    "Find trains to Pune",
    "Flights to Delhi",
  ]);

  // Audio & Speech references
  const recognitionRef = useRef<any>(null);
  const synthRef = useRef<SpeechSynthesis | null>(null);
  const currentUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const transcriptScrollRef = useRef<HTMLDivElement>(null);

  // Helper to compute contextual quick-reply suggestions from loaded session state
  const deriveContextualSuggestions = useCallback(
    (data: {
      slots?: any;
      hotels?: any[];
      places?: any[];
      itinerary?: any | null;
      options?: any[];
      selectedOption?: any | null;
    }): string[] => {
      const city =
        data.slots?.destination ||
        data.selectedOption?.destination ||
        data.hotels?.[0]?.city ||
        data.places?.[0]?.city ||
        data.itinerary?.destination;

      if (city) {
        const list: string[] = [];
        if (!data.itinerary) {
          list.push(`Create a 2-day itinerary for ${city}`);
        }
        if (!data.hotels || data.hotels.length === 0) {
          list.push(`Find nearby hotels in ${city}`);
        } else {
          list.push(`Compare top hotels in ${city}`);
        }
        if (!data.places || data.places.length === 0) {
          list.push(`Places to visit in ${city}`);
        } else {
          list.push(`Best local food in ${city}`);
        }
        list.push(`How to reach ${city}`);
        return list.slice(0, 4);
      }

      if (data.options && data.options.length > 0) {
        return ["Select option 1", "Select option 2", "Compare fares"];
      }

      return [
        "Travel from Nagpur to Mumbai tomorrow morning",
        "Find trains from Mumbai to Pune",
        "Places to visit in Shillong",
      ];
    },
    [],
  );

  // Initialize or recover travel session
  const getTravelOrganizationId = useCallback(
    () =>
      process.env.NEXT_PUBLIC_TRAVEL_ORGANIZATION_ID ||
      process.env.NEXT_PUBLIC_DEMO_ORGANIZATION_ID ||
      "",
    [],
  );

  const initializeSession = useCallback(
    async (options?: { forceNew?: boolean }) => {
      const organizationId = getTravelOrganizationId();
      if (!organizationId) {
        console.warn(
          "Missing NEXT_PUBLIC_TRAVEL_ORGANIZATION_ID or NEXT_PUBLIC_DEMO_ORGANIZATION_ID",
        );
        return null;
      }

      const existingToken = options?.forceNew
        ? undefined
        : localStorage.getItem("aivon_travel_session") || undefined;

      try {
        const session = await createOrGetSession({
          organizationId,
          sessionToken: existingToken,
        });
        if (!session) return null;
        localStorage.setItem("aivon_travel_session", session.sessionToken);
        setSessionToken(session.sessionToken);
        setWorkflowState(session.status);
        setTravelSlots(session.extractedSlots || {});
        try {
          const loadedOptions = session.searchResults
            ? JSON.parse(session.searchResults)
            : [];
          const loadedSelected = session.selectedOption
            ? JSON.parse(session.selectedOption)
            : null;
          const loadedHotels = session.hotelResults
            ? JSON.parse(session.hotelResults)
            : [];
          const loadedPlaces = session.placesResults
            ? JSON.parse(session.placesResults)
            : [];
          const loadedItinerary = session.itinerary
            ? JSON.parse(session.itinerary)
            : null;
          setOptions(loadedOptions);
          setSelectedOption(loadedSelected);
          setHotels(loadedHotels);
          setPlaces(loadedPlaces);
          setItinerary(loadedItinerary);
          setQuickReplies(
            deriveContextualSuggestions({
              slots: session.extractedSlots,
              hotels: loadedHotels,
              places: loadedPlaces,
              itinerary: loadedItinerary,
              options: loadedOptions,
              selectedOption: loadedSelected,
            }),
          );
          if (session.conversationHistory) {
            const parsedHistory = JSON.parse(session.conversationHistory);
            if (Array.isArray(parsedHistory) && parsedHistory.length > 0) {
              setMessages(
                parsedHistory.map((m: any, i: number) => ({
                  id: `hist_${i}_${session.lastActiveAt}`,
                  role: m.role === "user" ? "user" : "assistant",
                  text: String(m.content || ""),
                  timestamp: new Date(session.lastActiveAt).toLocaleTimeString(
                    [],
                    { hour: "2-digit", minute: "2-digit" },
                  ),
                })),
              );
            }
          }
        } catch {
          setOptions([]);
          setSelectedOption(null);
          setHotels([]);
          setPlaces([]);
          setItinerary(null);
        }
        return session.sessionToken;
      } catch (err: any) {
        const code = err?.data?.code;
        if (existingToken && code === "UNAUTHORIZED") {
          localStorage.removeItem("aivon_travel_session");
          const freshSession = await createOrGetSession({
            organizationId,
            sessionToken: undefined,
          });
          if (!freshSession) return null;
          localStorage.setItem(
            "aivon_travel_session",
            freshSession.sessionToken,
          );
          setSessionToken(freshSession.sessionToken);
          setWorkflowState(freshSession.status);
          setOptions([]);
          setSelectedOption(null);
          return freshSession.sessionToken;
        }
        throw err;
      }
    },
    [createOrGetSession, getTravelOrganizationId],
  );

  // Initialize travel session on mount
  useEffect(() => {
    initializeSession().catch((err) =>
      console.warn("Failed to load initial session:", err),
    );

    // Initialize speech synthesis
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      synthRef.current = window.speechSynthesis;
    }

    // Initial assistant welcome greeting
    setMessages([
      {
        id: "msg_welcome",
        role: "assistant",
        text: "Namaste! I am your AI Travel Agent. Where would you like to travel today? You can speak naturally, for example 'I need to travel from Nagpur to Mumbai tomorrow morning'.",
        timestamp: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      },
    ]);
  }, [initializeSession]);

  // Auto-scroll transcript
  useEffect(() => {
    if (transcriptScrollRef.current) {
      transcriptScrollRef.current.scrollTop =
        transcriptScrollRef.current.scrollHeight;
    }
  }, [messages, liveTranscript]);

  // Spoken Output Generator using Web Speech API with cancellation, mute & Indian English natural voice
  const speakAgentResponse = useCallback(
    (text: string, onEnd?: () => void) => {
      if (isMuted || !synthRef.current) return;

      // Barge-in: cancel any active speech playback
      synthRef.current.cancel();

      const cleanSpoken = text
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/#{1,6}\s+/g, "")
        .replace(/(\*\*|\*|__|_)/g, "")
        .replace(/\s+/g, " ")
        .trim();

      if (!cleanSpoken) return;

      const utterance = new SpeechSynthesisUtterance(cleanSpoken);
      utterance.rate = 1.0;
      utterance.pitch = 1.02;

      // Pick English (India) or pleasant default voice if available
      const voices = synthRef.current.getVoices();
      const inVoice = voices.find(
        (v) => v.lang.includes("en-IN") || v.name.includes("India"),
      );
      if (inVoice) {
        utterance.voice = inVoice;
      }

      utterance.onstart = () => {
        setVoiceState("speaking");
      };

      utterance.onend = () => {
        setVoiceState("idle");
        if (onEnd) onEnd();
      };

      utterance.onerror = (e) => {
        console.warn("Speech synthesis error or interrupt:", e);
        setVoiceState("idle");
      };

      currentUtteranceRef.current = utterance;
      synthRef.current.speak(utterance);
    },
    [isMuted],
  );

  // Toggle voice output mute / unmute
  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      if (next && synthRef.current) {
        synthRef.current.cancel();
        setVoiceState("idle");
      }
      return next;
    });
  }, []);

  // Barge-in Interruption: Stop agent speaking instantly
  const interruptAgent = useCallback(() => {
    if (synthRef.current) {
      synthRef.current.cancel();
    }
    setVoiceState("idle");
  }, []);

  // Turn submission handler
  const handleUserTurn = useCallback(
    async (spokenInput: string) => {
      if (!spokenInput || !spokenInput.trim()) return;

      const trimmed = spokenInput.trim();
      interruptAgent(); // Stop any pending speech

      // Append user message to transcript
      const userMsg: Message = {
        id: `msg_user_${Date.now()}`,
        role: "user",
        text: trimmed,
        timestamp: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };
      setMessages((prev) => [...prev, userMsg]);
      setLiveTranscript("");
      setVoiceState("processing");

      try {
        const activeToken =
          sessionToken || (await initializeSession({ forceNew: true }));
        if (!activeToken) {
          throw new Error("Travel session is not configured.");
        }

        const result = await processSpokenTurn({
          sessionToken: activeToken,
          spokenText: trimmed,
        });

        // Append assistant response to transcript with contextual suggestions
        const assistantMsg: Message = {
          id: `msg_asst_${Date.now()}`,
          role: "assistant",
          text: result.spokenResponse,
          timestamp: new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
          suggestions: result.suggestedQuickReplies,
        };
        setMessages((prev) => [...prev, assistantMsg]);
        setWorkflowState(result.nextState);

        const prevHotelCount = hotels.length;
        const prevPlaceCount = places.length;
        const prevHadItinerary = Boolean(itinerary);
        const prevOptionCount = options.length;

        if (result.options) setOptions(result.options);
        if (result.selectedOption) setSelectedOption(result.selectedOption);
        if (result.slots) setTravelSlots(result.slots);
        if (result.hotels) setHotels(result.hotels);
        if (result.places) setPlaces(result.places);
        if (result.itinerary) setItinerary(result.itinerary);
        setConfirmationRequired(result.confirmationRequired);
        if (result.suggestedQuickReplies)
          setQuickReplies(result.suggestedQuickReplies);
        if (result.bookingResult?.success)
          setBookingConfirmed(result.bookingResult);

        // Auto-switch right workspace tab to whichever data just arrived
        if (result.bookingResult?.success) {
          setActiveTab("transport");
        } else if (result.itinerary && !prevHadItinerary) {
          setActiveTab("itinerary");
        } else if (result.hotels && result.hotels.length > prevHotelCount) {
          setActiveTab("hotels");
        } else if (result.places && result.places.length > prevPlaceCount) {
          setActiveTab("places");
        } else if (result.options && result.options.length > 0 && result.options.length !== prevOptionCount) {
          setActiveTab("transport");
        }

        // Always clear "processing" state once the response arrives
        // (even when voice is muted or browser blocks speech autoplay).
        setVoiceState("idle");

        // Speak concise voice summary out loud (different from full chat text)
        speakAgentResponse(result.voiceSummary || result.spokenResponse);
      } catch (err: any) {
        console.error("Failed to process spoken turn:", err);
        setVoiceState("error");
        setMessages((prev) => [
          ...prev,
          {
            id: `msg_err_${Date.now()}`,
            role: "assistant",
            text: "I am having trouble connecting to travel inventory right now. Please try again.",
            timestamp: new Date().toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            }),
          },
        ]);
      }
    },
    [
      sessionToken,
      initializeSession,
      processSpokenTurn,
      interruptAgent,
      speakAgentResponse,
      hotels.length,
      places.length,
      itinerary,
      options.length,
    ],
  );

  // Browser Web Speech Recognition Start
  const startListening = useCallback(() => {
    interruptAgent();

    const SpeechRecognition =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      alert(
        "Voice speech recognition is not supported in this browser. You can type in the box below!",
      );
      return;
    }

    try {
      const recognition = new SpeechRecognition();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = "en-IN"; // Default to Indian English recognition

      recognition.onstart = () => {
        setVoiceState("listening");
      };

      recognition.onresult = (event: any) => {
        let interim = "";
        let final = "";

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          if (event.results[i].isFinal) {
            final += event.results[i][0].transcript;
          } else {
            interim += event.results[i][0].transcript;
          }
        }

        if (interim) {
          setLiveTranscript(interim);
        }

        if (final) {
          setLiveTranscript(final);
          recognition.stop();
          handleUserTurn(final);
        }
      };

      recognition.onerror = (event: any) => {
        console.warn("Speech recognition error:", event.error);
        setVoiceState("idle");
      };

      recognition.onend = () => {
        if (voiceState === "listening") {
          setVoiceState("idle");
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (err) {
      console.error("Failed to start speech recognition:", err);
      setVoiceState("idle");
    }
  }, [interruptAgent, voiceState, handleUserTurn]);

  // Stop listening
  const stopListening = useCallback(() => {
    if (recognitionRef.current) {
      recognitionRef.current.stop();
    }
    setVoiceState("idle");
  }, []);

  // Confirm Booking Action (Consequential Safeguard)
  const handleConfirmBooking = async () => {
    if (!selectedOption) return;
    setVoiceState("processing");

    try {
      const res = await confirmBookingMutation({
        sessionToken,
        confirmedByCustomer: true,
        passengers: [
          {
            name: "Yash Giradkar",
            age: 28,
            gender: "Male",
          },
        ],
        idempotencyKey: `idemp_${selectedOption.id}_${Date.now()}`,
      });

      setBookingConfirmed(res);
      setConfirmationRequired(false);
      setWorkflowState("BOOKED");

      const dest = selectedOption.destination || "your destination";
      setQuickReplies([
        `Find nearby hotels in ${dest}`,
        `Places to visit in ${dest}`,
        `Create a 2-day itinerary for ${dest}`,
        "Plan another trip",
      ]);

      const spoken = `Congratulations! Your ticket is confirmed with booking reference ${res.bookingReference} on the ${selectedOption.serviceName}. Would you like me to find nearby hotels, show places to visit in ${dest}, create a day-by-day itinerary, or help with another task?`;
      setMessages((prev) => [
        ...prev,
        {
          id: `msg_conf_${Date.now()}`,
          role: "assistant",
          text: spoken,
          timestamp: new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ]);
      speakAgentResponse(spoken);
    } catch (err: any) {
      alert(`Booking execution error: ${err.message}`);
      setVoiceState("idle");
    }
  };

  // Load a past session from the Chat History drawer
  const handleSelectHistorySession = async (targetToken: string) => {
    interruptAgent();
    const organizationId = getTravelOrganizationId();
    if (!organizationId) return;
    try {
      const session = await createOrGetSession({
        organizationId,
        sessionToken: targetToken,
      });
      if (!session) return;
      localStorage.setItem("aivon_travel_session", session.sessionToken);
      setSessionToken(session.sessionToken);
      setWorkflowState(session.status);
      setTravelSlots(session.extractedSlots || {});
      setBookingConfirmed(null);
      setConfirmationRequired(Boolean(session.confirmationRequired));
      try {
        setOptions(session.searchResults ? JSON.parse(session.searchResults) : []);
        setSelectedOption(
          session.selectedOption ? JSON.parse(session.selectedOption) : null,
        );
        setHotels(session.hotelResults ? JSON.parse(session.hotelResults) : []);
        setPlaces(session.placesResults ? JSON.parse(session.placesResults) : []);
        setItinerary(session.itinerary ? JSON.parse(session.itinerary) : null);
        if (session.conversationHistory) {
          const parsedHistory = JSON.parse(session.conversationHistory);
          if (Array.isArray(parsedHistory) && parsedHistory.length > 0) {
            setMessages(
              parsedHistory.map((m: any, i: number) => ({
                id: `hist_${i}_${session.lastActiveAt}`,
                role: m.role === "user" ? "user" : "assistant",
                text: String(m.content || ""),
                timestamp: new Date(session.lastActiveAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              })),
            );
          } else {
            setMessages([
              {
                id: `msg_empty_${session._id}`,
                role: "assistant",
                text: "Loaded saved trip session. How can I help you continue?",
                timestamp: new Date(session.lastActiveAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              },
            ]);
          }
        } else {
          setMessages([
            {
              id: `msg_empty_${session._id}`,
              role: "assistant",
              text: "Loaded saved trip session. How can I help you continue?",
              timestamp: new Date(session.lastActiveAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              }),
            },
          ]);
        }
      } catch {
        setOptions([]);
        setSelectedOption(null);
        setHotels([]);
        setPlaces([]);
        setItinerary(null);
      }
      setShowHistory(false);
    } catch (err) {
      console.warn("Failed to load history session:", err);
    }
  };

  // Reset conversation (New Chat)
  const handleResetConversation = async () => {
    interruptAgent();
    if (sessionToken) {
      await cancelSessionMutation({ sessionToken }).catch((err) =>
        console.warn("Failed to cancel previous session:", err),
      );
    }
    localStorage.removeItem("aivon_travel_session");
    setSessionToken("");
    setWorkflowState("COLLECTING_REQUIREMENTS");
    setOptions([]);
    setSelectedOption(null);
    setTravelSlots({});
    setHotels([]);
    setPlaces([]);
    setItinerary(null);
    setBookingConfirmed(null);
    setConfirmationRequired(false);
    setActiveTab("transport");
    setQuickReplies([
      "Travel from Nagpur to Mumbai tomorrow morning",
      "Find flights from Delhi to Mumbai",
      "Places to visit in Pune",
      "Create a 2-day Goa itinerary",
    ]);
    await initializeSession({ forceNew: true }).catch((err) =>
      console.warn("Failed to start new travel session:", err),
    );
    setMessages([
      {
        id: `msg_new_${Date.now()}`,
        role: "assistant",
        text: "I have started a new search session. Where would you like to travel?",
        timestamp: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      },
    ]);
  };

  const destLabel =
    travelSlots?.destination || selectedOption?.destination || "your destination";

  const renderMarkdownText = (text: string) =>
    text.split("\n").map((line, lineIdx, arr) => {
      const headingMatch = line.match(/^#{1,4}\s+(.*)$/);
      const content = headingMatch ? headingMatch[1]! : line;
      const rendered = content.split(/(\*\*[^*]+\*\*)/g).map((part, idx) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={idx} className="font-semibold text-white">
            {part.slice(2, -2)}
          </strong>
        ) : (
          <React.Fragment key={idx}>{part}</React.Fragment>
        ),
      );
      return (
        <React.Fragment key={lineIdx}>
          {headingMatch ? (
            <span className="block font-semibold text-blue-300 mt-2 mb-0.5">
              {rendered}
            </span>
          ) : (
            rendered
          )}
          {lineIdx < arr.length - 1 && !headingMatch && "\n"}
        </React.Fragment>
      );
    });

  const tabs: {
    id: WorkspaceTab;
    label: string;
    count: number;
    icon: React.ReactNode;
  }[] = [
    {
      id: "transport",
      label: "Transport",
      count: options.length,
      icon: <Plane className="h-3.5 w-3.5" />,
    },
    {
      id: "hotels",
      label: "Hotels",
      count: hotels.length,
      icon: <Hotel className="h-3.5 w-3.5" />,
    },
    {
      id: "places",
      label: "Places",
      count: places.length,
      icon: <Landmark className="h-3.5 w-3.5" />,
    },
    {
      id: "itinerary",
      label: "Itinerary",
      count: itinerary?.days?.length || 0,
      icon: <CalendarDays className="h-3.5 w-3.5" />,
    },
  ];

  return (
    <div className="h-screen overflow-hidden bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-blue-600 selection:text-white">
      {/* Enterprise Top Header Bar */}
      <header className="h-14 shrink-0 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-xl z-40 px-4 md:px-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 rounded-lg bg-gradient-to-tr from-blue-600 via-indigo-600 to-cyan-400 p-[1px] shrink-0 shadow-md shadow-blue-500/20">
            <div className="h-full w-full bg-slate-950 rounded-[7px] flex items-center justify-center">
              <Compass className="h-4 w-4 text-cyan-400" />
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-white truncate">
                Aivon Travel Concierge
              </h1>
              <span className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 bg-emerald-500/10 text-emerald-400 rounded-full text-[10px] font-medium border border-emerald-500/20">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Duffel / IRCTC + Cache
              </span>
            </div>
            {travelSlots?.origin || travelSlots?.destination ? (
              <p className="text-[11px] text-slate-400 truncate">
                {travelSlots?.origin || "Origin"} →{" "}
                {travelSlots?.destination || "Destination"}
                {travelSlots?.travelDate ? ` • ${travelSlots.travelDate}` : ""}
              </p>
            ) : (
              <p className="text-[11px] text-slate-500 truncate">
                Voice-first enterprise travel & itinerary workspace
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={toggleMute}
            className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-all ${
              isMuted
                ? "bg-red-500/10 text-red-300 border-red-500/30 hover:bg-red-500/20"
                : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-700 hover:text-white"
            }`}
            title={isMuted ? "Unmute voice agent" : "Mute voice agent"}
          >
            {isMuted ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {isMuted ? "Muted" : "Voice On"}
            </span>
          </button>

          <button
            onClick={() => setShowHistory((prev) => !prev)}
            className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-all ${
              showHistory
                ? "bg-blue-600/20 text-blue-300 border-blue-500/40"
                : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-700 hover:text-white"
            }`}
            title="View chat history"
          >
            <History className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">History</span>
          </button>

          <button
            onClick={handleResetConversation}
            className="flex items-center gap-1.5 text-xs font-medium text-white px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 transition-all shadow-sm shadow-blue-600/25"
            title="Start a new chat"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Chat</span>
          </button>
        </div>
      </header>

      {/* Chat History Slide-Over Drawer */}
      {showHistory && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          onClick={() => setShowHistory(false)}
        >
          <div
            className="w-full max-w-sm bg-slate-950 border-l border-slate-800 h-full flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 text-blue-400" />
                <h2 className="text-sm font-semibold text-white">
                  Chat History
                </h2>
              </div>
              <button
                onClick={() => setShowHistory(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-all"
                aria-label="Close chat history"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-3 border-b border-slate-800/80">
              <button
                onClick={() => {
                  setShowHistory(false);
                  handleResetConversation();
                }}
                className="w-full flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg py-2 transition-all"
              >
                <Plus className="h-3.5 w-3.5" />
                Start New Chat
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-2">
              {!sessionHistory || sessionHistory.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-8">
                  No past travel chats yet.
                </p>
              ) : (
                sessionHistory.map((item: any) => {
                  const isActive = item.sessionToken === sessionToken;
                  const title =
                    item.origin && item.destination
                      ? `${item.origin} → ${item.destination}`
                      : item.destination
                        ? `Trip to ${item.destination}`
                        : item.lastSpokenTurn?.slice(0, 40) || "New Travel Chat";
                  return (
                    <button
                      key={item._id}
                      onClick={() =>
                        handleSelectHistorySession(item.sessionToken)
                      }
                      className={`w-full text-left rounded-xl p-3 border transition-all ${
                        isActive
                          ? "bg-blue-950/50 border-blue-500/50"
                          : "bg-slate-900/70 border-slate-800 hover:border-slate-700 hover:bg-slate-900"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white truncate">
                          {title}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 shrink-0">
                          {item.bookingReference ? "Booked" : item.status}
                        </span>
                      </div>
                      {item.lastSpokenTurn && (
                        <p className="text-[11px] text-slate-400 truncate mt-1">
                          {item.lastSpokenTurn}
                        </p>
                      )}
                      <div className="flex items-center justify-between text-[10px] text-slate-500 mt-1.5">
                        <span>{item.travelDate || "No date set"}</span>
                        <span>
                          {new Date(item.lastActiveAt).toLocaleString([], {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Fixed-Viewport 2-Column Enterprise Split Workspace */}
      <main className="flex-1 min-h-0 w-full max-w-[1600px] mx-auto grid grid-cols-1 lg:grid-cols-12">
        {/* LEFT COLUMN: Always-Pinned Voice & Conversation Hub */}
        <section className="lg:col-span-5 flex flex-col min-h-0 border-b lg:border-b-0 lg:border-r border-slate-800/80 bg-slate-950">
          {/* Compact Voice Status & Control Strip */}
          <div className="shrink-0 px-4 py-3 border-b border-slate-800/80 bg-slate-900/40 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                onClick={
                  voiceState === "listening" ? stopListening : startListening
                }
                className={`h-10 w-10 rounded-full flex items-center justify-center shrink-0 transition-all active:scale-95 shadow-lg ${
                  voiceState === "listening"
                    ? "bg-emerald-500 text-white ring-4 ring-emerald-500/20 shadow-emerald-500/30"
                    : voiceState === "speaking"
                      ? "bg-cyan-500 text-white ring-4 ring-cyan-500/20 shadow-cyan-500/30"
                      : "bg-blue-600 hover:bg-blue-500 text-white shadow-blue-600/25"
                }`}
                aria-label={
                  voiceState === "listening"
                    ? "Stop microphone"
                    : "Start speaking"
                }
              >
                {voiceState === "listening" ? (
                  <Square className="h-4 w-4 fill-white" />
                ) : voiceState === "speaking" ? (
                  <Volume2 className="h-4 w-4 animate-pulse" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      voiceState === "listening"
                        ? "bg-emerald-400 animate-pulse"
                        : voiceState === "speaking"
                          ? "bg-cyan-400 animate-pulse"
                          : voiceState === "processing"
                            ? "bg-purple-400 animate-pulse"
                            : "bg-slate-600"
                    }`}
                  />
                  <span className="text-xs font-medium text-slate-200">
                    {voiceState === "listening"
                      ? "Listening..."
                      : voiceState === "speaking"
                        ? "Speaking summary..."
                        : voiceState === "processing"
                          ? "Thinking & checking tools..."
                          : isMuted
                            ? "Voice muted • Tap mic to talk"
                            : "Ready • Tap mic or type below"}
                  </span>
                </div>
                {liveTranscript && (
                  <p className="text-[11px] text-cyan-300 italic truncate mt-0.5">
                    “{liveTranscript}”
                  </p>
                )}
              </div>
            </div>

            {voiceState === "speaking" && (
              <button
                onClick={interruptAgent}
                className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-md bg-red-500/15 text-red-300 border border-red-500/30 hover:bg-red-500/25 text-[11px] font-medium transition-all"
              >
                <Square className="h-2.5 w-2.5 fill-red-400" />
                Stop
              </button>
            )}
          </div>

          {/* Scrollable Chat Transcript */}
          <div
            ref={transcriptScrollRef}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 space-y-4"
          >
            {messages.map((msg, msgIdx) => {
              const isLatestAssistant =
                msg.role === "assistant" && msgIdx === messages.length - 1;
              const inlineSuggestions =
                msg.suggestions && msg.suggestions.length > 0
                  ? msg.suggestions
                  : isLatestAssistant
                    ? quickReplies
                    : [];

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-4 py-2.5 text-[13px] whitespace-pre-wrap leading-relaxed ${
                      msg.role === "user"
                        ? "bg-blue-600 text-white rounded-br-sm shadow-sm"
                        : "bg-slate-900 text-slate-100 rounded-bl-sm border border-slate-800"
                    }`}
                  >
                    {renderMarkdownText(msg.text)}
                  </div>
                  <span className="text-[10px] text-slate-500 mt-1 px-1">
                    {msg.role === "user" ? "You" : "Aivon"} • {msg.timestamp}
                  </span>

                  {/* Contextual Suggestions directly after every assistant reply */}
                  {msg.role === "assistant" &&
                    inlineSuggestions.length > 0 &&
                    isLatestAssistant && (
                      <div className="mt-2.5 max-w-[95%] flex flex-wrap gap-1.5">
                        {inlineSuggestions.map((prompt, sIdx) => (
                          <button
                            key={sIdx}
                            onClick={() => handleUserTurn(prompt)}
                            disabled={voiceState === "processing"}
                            className="text-[11px] bg-slate-900 hover:bg-blue-600/15 text-slate-300 hover:text-blue-200 border border-slate-800 hover:border-blue-500/40 px-2.5 py-1 rounded-full transition-all text-left disabled:opacity-50"
                          >
                            {prompt}
                          </button>
                        ))}
                      </div>
                    )}
                </div>
              );
            })}

            {voiceState === "processing" && (
              <div className="flex items-start">
                <div className="rounded-2xl rounded-bl-sm bg-slate-900 border border-slate-800 px-4 py-2.5 text-xs text-slate-400 flex items-center gap-2">
                  <Sparkles className="h-3.5 w-3.5 text-blue-400 animate-spin" />
                  Working on your request...
                </div>
              </div>
            )}
          </div>

          {/* Sticky Bottom Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (textInput.trim() && voiceState !== "processing") {
                handleUserTurn(textInput);
                setTextInput("");
              }
            }}
            className="shrink-0 p-3 border-t border-slate-800/80 bg-slate-900/40 flex items-center gap-2"
          >
            <input
              type="text"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Ask about flights, trains, hotels, places, or itinerary..."
              className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 transition-all placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={!textInput.trim() || voiceState === "processing"}
              className="h-10 w-10 shrink-0 rounded-xl bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40 disabled:hover:bg-blue-600 transition-all flex items-center justify-center"
              aria-label="Send message"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </section>

        {/* RIGHT COLUMN: Enterprise Tabbed Trip Workspace */}
        <section className="lg:col-span-7 flex flex-col min-h-0 bg-slate-950/60">
          {/* Compact Active Booking Strip (always visible when confirmed) */}
          {bookingConfirmed && (
            <div className="shrink-0 px-5 py-2.5 bg-emerald-950/60 border-b border-emerald-500/30 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                <span className="text-xs font-semibold text-emerald-200 truncate">
                  Booking Confirmed: {bookingConfirmed.bookingReference}
                </span>
                {selectedOption && (
                  <span className="hidden sm:inline text-[11px] text-emerald-300/80 truncate">
                    • {selectedOption.originCode} → {selectedOption.destinationCode}
                  </span>
                )}
              </div>
              <span className="text-xs font-bold text-emerald-300 shrink-0">
                ₹{bookingConfirmed.totalFare}
              </span>
            </div>
          )}

          {/* Enterprise Tab Bar */}
          <div className="shrink-0 px-4 pt-3 border-b border-slate-800/80 bg-slate-900/30 flex items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-all whitespace-nowrap ${
                    isActive
                      ? "border-blue-500 text-white"
                      : "border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700"
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.count > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${
                        isActive
                          ? "bg-blue-500/20 text-blue-300"
                          : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Independently Scrollable Tab Content Area */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 space-y-5">
            {/* TRANSPORT TAB */}
            {activeTab === "transport" && (
              <>
                {bookingConfirmed && (
                  <div className="rounded-2xl bg-gradient-to-r from-emerald-950/70 to-teal-950/70 border border-emerald-500/40 p-5 shadow-xl">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 rounded-full bg-emerald-500/20 flex items-center justify-center border border-emerald-500/30">
                          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                        </div>
                        <div>
                          <span className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider">
                            Booking Confirmed
                          </span>
                          <h3 className="text-base font-bold text-white">
                            Reference: {bookingConfirmed.bookingReference}
                          </h3>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-lg font-bold text-emerald-400">
                          ₹{bookingConfirmed.totalFare}
                        </div>
                        <span className="text-[11px] text-slate-400">
                          Simulated Booking (Demo)
                        </span>
                      </div>
                    </div>

                    {selectedOption && (
                      <div className="mt-4 pt-4 border-t border-emerald-500/20 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                        <div>
                          <span className="text-slate-400">Service</span>
                          <p className="font-semibold text-white">
                            {selectedOption.providerName
                              ? `${selectedOption.providerName} `
                              : ""}
                            {selectedOption.serviceNumber
                              ? `${selectedOption.serviceNumber} `
                              : ""}
                            • {selectedOption.serviceName}
                          </p>
                        </div>
                        <div>
                          <span className="text-slate-400">Travel Date</span>
                          <p className="font-semibold text-white">
                            {travelSlots?.travelDate || "Not specified"}
                          </p>
                        </div>
                        <div>
                          <span className="text-slate-400">Route</span>
                          <p className="font-semibold text-white">
                            {selectedOption.origin} ({selectedOption.originCode}) →{" "}
                            {selectedOption.destination} (
                            {selectedOption.destinationCode})
                          </p>
                        </div>
                        <div>
                          <span className="text-slate-400">Departure</span>
                          <p className="font-semibold text-white">
                            {selectedOption.departureTime} (
                            {selectedOption.originCode})
                          </p>
                        </div>
                        <div>
                          <span className="text-slate-400">Arrival</span>
                          <p className="font-semibold text-white">
                            {selectedOption.arrivalTime} (
                            {selectedOption.destinationCode})
                          </p>
                        </div>
                        <div>
                          <span className="text-slate-400">
                            Class, Seat & Passengers
                          </span>
                          <p className="font-semibold text-white">
                            {selectedOption.seatClass} • Seat{" "}
                            {bookingConfirmed.passengers?.[0]?.seatNumber || "TBD"}{" "}
                            (
                            {bookingConfirmed.passengers?.length ||
                              travelSlots?.passengerCount ||
                              1}{" "}
                            pax)
                          </p>
                        </div>
                      </div>
                    )}

                    <div className="mt-4 pt-3 border-t border-emerald-500/20 flex flex-wrap gap-2">
                      <button
                        onClick={() =>
                          handleUserTurn(`Find nearby hotels in ${destLabel}`)
                        }
                        className="text-xs px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-500/30 flex items-center gap-1.5 transition-all"
                      >
                        <Hotel className="h-3.5 w-3.5" />
                        Find Nearby Hotels
                      </button>
                      <button
                        onClick={() =>
                          handleUserTurn(`Show places to visit in ${destLabel}`)
                        }
                        className="text-xs px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/30 flex items-center gap-1.5 transition-all"
                      >
                        <Landmark className="h-3.5 w-3.5" />
                        Places to Visit
                      </button>
                      <button
                        onClick={() =>
                          handleUserTurn(
                            `Create a 2-day itinerary for ${destLabel}`,
                          )
                        }
                        className="text-xs px-3 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-200 border border-blue-500/30 flex items-center gap-1.5 transition-all"
                      >
                        <CalendarDays className="h-3.5 w-3.5" />
                        Create 2-Day Itinerary
                      </button>
                    </div>
                  </div>
                )}

                {options.length > 0 && !bookingConfirmed && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                        <Luggage className="h-4 w-4 text-blue-400" />
                        Available Options ({options.length})
                      </h2>
                      <span className="text-xs text-slate-400">
                        Select a card or speak your choice
                      </span>
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                      {options.map((opt: any, index: number) => {
                        const isSelected = selectedOption?.id === opt.id;
                        return (
                          <div
                            key={opt.id || index}
                            onClick={() =>
                              handleUserTurn(`Select option ${index + 1}`)
                            }
                            className={`cursor-pointer rounded-xl border p-4 transition-all relative ${
                              isSelected
                                ? "bg-blue-950/50 border-blue-500 ring-1 ring-blue-500/30"
                                : "bg-slate-900/70 border-slate-800 hover:border-slate-700 hover:bg-slate-900"
                            }`}
                          >
                            {opt.isRecommended && (
                              <span className="absolute -top-2.5 right-3 bg-gradient-to-r from-blue-600 to-cyan-500 text-white text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider">
                                Top Pick
                              </span>
                            )}
                            <div className="flex items-center justify-between gap-2 mb-2">
                              <div className="flex items-center gap-2 min-w-0">
                                {opt.transportMode === "train" && (
                                  <Train className="h-4 w-4 text-emerald-400 shrink-0" />
                                )}
                                {opt.transportMode === "flight" && (
                                  <Plane className="h-4 w-4 text-blue-400 shrink-0" />
                                )}
                                {opt.transportMode === "bus" && (
                                  <Bus className="h-4 w-4 text-amber-400 shrink-0" />
                                )}
                                <span className="text-xs font-semibold text-white truncate">
                                  #{index + 1} {opt.serviceName}
                                </span>
                              </div>
                              <span className="text-sm font-bold text-emerald-400 shrink-0">
                                ₹{opt.fare}
                              </span>
                            </div>

                            <div className="flex items-center justify-between text-xs text-slate-300 my-2.5">
                              <div>
                                <p className="text-base font-bold text-white">
                                  {opt.departureTime}
                                </p>
                                <p className="text-[11px] text-slate-400">
                                  {opt.originCode}
                                </p>
                              </div>
                              <div className="flex flex-col items-center">
                                <span className="text-[10px] text-slate-400">
                                  {opt.duration}
                                </span>
                                <div className="w-16 h-[2px] bg-slate-700 relative my-1">
                                  <div className="absolute left-1/2 -top-1 -translate-x-1/2 h-2 w-2 rounded-full bg-blue-400" />
                                </div>
                                <span className="text-[10px] text-slate-500">
                                  {opt.stops === 0
                                    ? "Non-stop"
                                    : `${opt.stops} stops`}
                                </span>
                              </div>
                              <div className="text-right">
                                <p className="text-base font-bold text-white">
                                  {opt.arrivalTime}
                                </p>
                                <p className="text-[11px] text-slate-400">
                                  {opt.destinationCode}
                                </p>
                              </div>
                            </div>

                            <div className="mt-3 pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[11px]">
                              <span className="text-slate-400 truncate">
                                {opt.seatClass}
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                                    opt.source === "duffel_sandbox"
                                      ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
                                      : opt.source === "rapidapi_irctc"
                                        ? "bg-cyan-500/10 text-cyan-300 border-cyan-500/30"
                                        : opt.source === "fallback_snapshot"
                                          ? "bg-amber-500/10 text-amber-300 border-amber-500/30"
                                          : "bg-slate-800 text-slate-400 border-slate-700"
                                  }`}
                                >
                                  {opt.source === "duffel_sandbox"
                                    ? "Duffel Sandbox"
                                    : opt.source === "rapidapi_irctc"
                                      ? "RapidAPI IRCTC"
                                      : opt.source === "fallback_snapshot"
                                        ? "Static Snapshot"
                                        : "AI Estimated"}
                                  {opt.cached ? " • Cached" : ""}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {confirmationRequired && selectedOption && (
                      <div className="p-4 rounded-xl bg-blue-950/40 border border-blue-500/40 flex flex-col sm:flex-row items-center justify-between gap-3">
                        <div>
                          <h4 className="text-[11px] font-semibold text-blue-300 uppercase tracking-wider">
                            Confirm Booking
                          </h4>
                          <p className="text-sm text-slate-200">
                            {selectedOption.serviceName} (
                            {selectedOption.departureTime}) for ₹
                            {selectedOption.fare}?
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() => handleUserTurn("cancel")}
                            className="px-3 py-1.5 text-xs text-slate-400 hover:text-white rounded-lg border border-slate-700"
                          >
                            Cancel
                          </button>
                          <button
                            onClick={() => {
                              if (selectedOption?.source === "duffel_sandbox") {
                                handleUserTurn("Yes, confirm and book the ticket");
                              } else {
                                handleConfirmBooking();
                              }
                            }}
                            className="px-4 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-500 rounded-lg shadow-md shadow-blue-600/30 flex items-center gap-1.5"
                          >
                            <ShieldCheck className="h-4 w-4" />
                            Confirm & Book
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {options.length === 0 && !bookingConfirmed && (
                  <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center px-6">
                    <div className="h-12 w-12 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center mb-3">
                      <Plane className="h-5 w-5 text-blue-400" />
                    </div>
                    <h3 className="text-sm font-semibold text-white">
                      No transport options yet
                    </h3>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm">
                      Ask Aivon for flights or trains on the left to view live
                      options, compare fares, and book a simulated ticket.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 mt-4">
                      {[
                        "Trains from Nagpur to Mumbai tomorrow",
                        "Flights from Nagpur to Mumbai tomorrow",
                        "Trains from Mumbai to Pune tomorrow",
                      ].map((prompt) => (
                        <button
                          key={prompt}
                          onClick={() => handleUserTurn(prompt)}
                          className="text-xs px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-blue-600/15 border border-slate-800 hover:border-blue-500/40 text-slate-300 transition-all"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* HOTELS TAB */}
            {activeTab === "hotels" && (
              <>
                {hotels.length > 0 ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                        <Hotel className="h-4 w-4 text-emerald-400" />
                        Nearby Hotels ({hotels.length})
                      </h2>
                      <span className="text-[11px] text-slate-400">
                        AI-estimated nightly rates
                      </span>
                    </div>
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                      {hotels.map((hotel: any, idx: number) => (
                        <div
                          key={hotel.id || idx}
                          className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col justify-between gap-3 relative hover:border-slate-700 transition-all"
                        >
                          {hotel.isRecommended && (
                            <span className="absolute -top-2 right-3 bg-emerald-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full uppercase">
                              Recommended
                            </span>
                          )}
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <h4 className="text-sm font-semibold text-white">
                                {hotel.name}
                              </h4>
                              <span className="flex items-center gap-0.5 text-xs text-amber-400 font-semibold shrink-0">
                                <Star className="h-3 w-3 fill-amber-400" />
                                {hotel.rating}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400 mt-0.5">
                              {hotel.area} • {hotel.distanceFromCenter}
                            </p>
                            <div className="flex flex-wrap gap-1 mt-2.5">
                              {(hotel.amenities || [])
                                .slice(0, 4)
                                .map((a: string, i: number) => (
                                  <span
                                    key={i}
                                    className="text-[10px] px-2 py-0.5 rounded-md bg-slate-800 text-slate-300"
                                  >
                                    {a}
                                  </span>
                                ))}
                            </div>
                          </div>
                          <div className="flex items-center justify-between pt-2.5 border-t border-slate-800/80">
                            <span className="text-sm font-bold text-emerald-400">
                              ₹{hotel.pricePerNight}
                              <span className="text-[10px] font-normal text-slate-400">
                                /night
                              </span>
                            </span>
                            <button
                              onClick={() =>
                                handleUserTurn(
                                  `Include ${hotel.name} in my itinerary for ${hotel.city}`,
                                )
                              }
                              className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-emerald-600/20 text-slate-200 hover:text-emerald-300 border border-slate-700 transition-all"
                            >
                              Plan around hotel
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center px-6">
                    <div className="h-12 w-12 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center mb-3">
                      <Hotel className="h-5 w-5 text-emerald-400" />
                    </div>
                    <h3 className="text-sm font-semibold text-white">
                      No hotels loaded yet
                    </h3>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm">
                      Discover budget, mid-range, or boutique stays near{" "}
                      {destLabel}.
                    </p>
                    <button
                      onClick={() =>
                        handleUserTurn(`Find nearby hotels in ${destLabel}`)
                      }
                      className="mt-4 text-xs px-3.5 py-2 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/30 text-emerald-200 transition-all"
                    >
                      Find Hotels in {destLabel}
                    </button>
                  </div>
                )}
              </>
            )}

            {/* PLACES TAB */}
            {activeTab === "places" && (
              <>
                {places.length > 0 ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                        <Landmark className="h-4 w-4 text-cyan-400" />
                        Places to Visit ({places.length})
                      </h2>
                      <span className="text-[11px] text-slate-400">
                        Top attractions & experiences
                      </span>
                    </div>
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                      {places.map((place: any, idx: number) => (
                        <div
                          key={place.id || idx}
                          className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 hover:border-slate-700 transition-all"
                        >
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <h4 className="text-sm font-semibold text-white">
                              {place.name}
                            </h4>
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-300 border border-cyan-500/20 shrink-0">
                              {place.category}
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 leading-relaxed">
                            {place.description}
                          </p>
                          <div className="mt-3 pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
                            <span>{place.bestTimeToVisit}</span>
                            <span>
                              {place.estimatedDuration} • {place.entryFee}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center px-6">
                    <div className="h-12 w-12 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center mb-3">
                      <Landmark className="h-5 w-5 text-cyan-400" />
                    </div>
                    <h3 className="text-sm font-semibold text-white">
                      No places loaded yet
                    </h3>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm">
                      Explore top attractions, heritage spots, and local
                      experiences around {destLabel}.
                    </p>
                    <button
                      onClick={() =>
                        handleUserTurn(`Places to visit in ${destLabel}`)
                      }
                      className="mt-4 text-xs px-3.5 py-2 rounded-lg bg-cyan-600/15 hover:bg-cyan-600/25 border border-cyan-500/30 text-cyan-200 transition-all"
                    >
                      Explore Places in {destLabel}
                    </button>
                  </div>
                )}
              </>
            )}

            {/* ITINERARY TAB */}
            {activeTab === "itinerary" && (
              <>
                {itinerary ? (
                  <div className="space-y-4">
                    <div className="rounded-2xl bg-slate-900/70 border border-blue-500/30 p-5">
                      <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                        <CalendarDays className="h-4 w-4 text-blue-400" />
                        {itinerary.title}
                      </h2>
                      <p className="text-xs text-slate-400 mt-1">
                        {itinerary.totalDays}-day plan for{" "}
                        {itinerary.destination}
                        {itinerary.estimatedBudget
                          ? ` • Est. budget: ${itinerary.estimatedBudget}`
                          : ""}
                      </p>
                    </div>
                    <div className="space-y-3">
                      {(itinerary.days || []).map((day: any) => (
                        <div
                          key={day.day}
                          className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2 text-xs"
                        >
                          <h4 className="font-semibold text-blue-300 text-sm">
                            Day {day.day}: {day.title}
                          </h4>
                          <p className="text-slate-300">
                            <span className="text-slate-500 font-medium">
                              Morning:{" "}
                            </span>
                            {day.morning}
                          </p>
                          <p className="text-slate-300">
                            <span className="text-slate-500 font-medium">
                              Afternoon:{" "}
                            </span>
                            {day.afternoon}
                          </p>
                          <p className="text-slate-300">
                            <span className="text-slate-500 font-medium">
                              Evening:{" "}
                            </span>
                            {day.evening}
                          </p>
                          <p className="text-emerald-400/90 text-[11px] pt-1 border-t border-slate-800/80">
                            Tip: {day.tips}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center px-6">
                    <div className="h-12 w-12 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center mb-3">
                      <CalendarDays className="h-5 w-5 text-blue-400" />
                    </div>
                    <h3 className="text-sm font-semibold text-white">
                      No itinerary created yet
                    </h3>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm">
                      Generate a practical day-by-day schedule for {destLabel}{" "}
                      combining your arrival, hotel, and nearby places.
                    </p>
                    <button
                      onClick={() =>
                        handleUserTurn(
                          `Create a 2-day itinerary for ${destLabel}`,
                        )
                      }
                      className="mt-4 text-xs px-3.5 py-2 rounded-lg bg-blue-600/15 hover:bg-blue-600/25 border border-blue-500/30 text-blue-200 transition-all"
                    >
                      Create 2-Day Itinerary for {destLabel}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
