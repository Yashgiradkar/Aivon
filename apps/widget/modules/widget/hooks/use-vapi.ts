"use client";

import Vapi from "@vapi-ai/web";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@workspace/backend/_generated/api";
import {
  contactSessionIdAtomFamily,
  conversationIdAtom,
  organizationIdAtom,
  vapiSecretsAtom,
  widgetSettingsAtom,
} from "../atoms/widget-atoms";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type VoiceCallState =
  | "idle"
  | "requesting-microphone"
  | "connecting"
  | "connected"
  | "listening"
  | "speaking"
  | "muted"
  | "ending"
  | "ended"
  | "error";

export interface TranscriptMessage {
  role: "user" | "assistant";
  text: string;
}

export interface UseVapiReturn {
  callState: VoiceCallState;
  isMuted: boolean;
  volumeLevel: number; // assistant audio level 0–1
  localVolumeLevel: number; // user mic level 0–1
  transcript: TranscriptMessage[];
  liveTranscript: string; // current partial transcript being spoken
  errorMessage: string | null;
  activeLanguage: string; // resolved language for UI display
  startCall: () => Promise<void>;
  endCall: () => void;
  toggleMute: () => void;
  retryCall: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// Turn-ID guard: each assistant response is tagged with a generation ID.
// When an interruption occurs, we invalidate any in-flight audio associated
// with the previous turn so stale chunks cannot restart cancelled speech.
// ---------------------------------------------------------------------------

let _globalTurnId = 0;
function nextTurnId() {
  return ++_globalTurnId;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export const useVapi = (): UseVapiReturn => {
  const vapiSecrets = useAtomValue(vapiSecretsAtom);
  const widgetSettings = useAtomValue(widgetSettingsAtom);
  const organizationId = useAtomValue(organizationIdAtom);
  const conversationId = useAtomValue(conversationIdAtom);
  const contactSessionId = useAtomValue(
    contactSessionIdAtomFamily(organizationId ?? "")
  );

  // Fetch org voice config (non-secret, safe to read in widget)
  const voiceConfig = useQuery(
    api.public.voiceSettings.getVoiceConfig,
    organizationId ? { organizationId } : "skip"
  );
  const registerVoiceCall = useMutation(api.public.queue.registerVoiceCall);
  const completeVoiceCall = useMutation(api.public.queue.completeVoiceCall);

  // Singleton Vapi instance — stored in ref to avoid stale closure issues
  const vapiRef = useRef<Vapi | null>(null);
  const isStartingRef = useRef(false); // duplicate-start guard
  // Preserve specific Vapi server endedReason so follow-up call-end / generic Daily ejection errors don't overwrite it
  const endedErrorReasonRef = useRef<string | null>(null);
  // Track current turn ID so stale speech-start events cannot revive ended turns
  const currentTurnIdRef = useRef<number>(0);
  // Track active Vapi call metadata so widget disconnects immediately sync to admin dashboard
  const activeVapiCallIdRef = useRef<string | null>(null);
  const callStartedAtRef = useRef<number | null>(null);
  const hasReportedEndRef = useRef<boolean>(false);
  const conversationIdRef = useRef(conversationId);
  const contactSessionIdRef = useRef(contactSessionId);
  const completeVoiceCallRef = useRef(completeVoiceCall);
  conversationIdRef.current = conversationId;
  contactSessionIdRef.current = contactSessionId;
  completeVoiceCallRef.current = completeVoiceCall;

  const reportCallEnded = useCallback((endReason?: string) => {
    const convId = conversationIdRef.current;
    const sessId = contactSessionIdRef.current;
    const vapiCallId = activeVapiCallIdRef.current;
    if (!convId || !sessId || !vapiCallId || hasReportedEndRef.current) {
      return;
    }
    hasReportedEndRef.current = true;
    const startedAt = callStartedAtRef.current;
    const durationSeconds = startedAt
      ? Math.max(0, Math.round((Date.now() - startedAt) / 1000))
      : undefined;
    const transcriptMessages = transcriptRef.current.slice(-20);

    void completeVoiceCallRef
      .current({
        conversationId: convId,
        contactSessionId: sessId,
        vapiCallId,
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        ...(transcriptMessages.length > 0 ? { transcriptMessages } : {}),
        ...(endReason ? { endReason } : {}),
      })
      .catch((err) => {
        console.warn("[Vapi] Failed to sync call end to backend:", err);
      });
  }, []);

  const [callState, setCallState] = useState<VoiceCallState>("idle");
  const [isMuted, setIsMuted] = useState(false);
  const [volumeLevel, setVolumeLevel] = useState(0);
  const [localVolumeLevel, setLocalVolumeLevel] = useState(0);
  const [transcript, setTranscript] = useState<TranscriptMessage[]>([]);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeLanguage, setActiveLanguage] = useState("en");

  // Keep a ref to the transcript so we can access latest value in callbacks
  // without stale closure issues
  const transcriptRef = useRef<TranscriptMessage[]>([]);
  transcriptRef.current = transcript;

  // ---------------------------------------------------------------------------
  // Initialize Vapi instance once (singleton)
  // ---------------------------------------------------------------------------
  const effectiveApiKey =
    vapiSecrets?.publicApiKey ||
    process.env.NEXT_PUBLIC_VAPI_PUBLIC_KEY ||
    "";

  useEffect(() => {
    if (!effectiveApiKey || vapiRef.current) {
      return;
    }

    const vapi = new Vapi(effectiveApiKey, undefined, { avoidEval: true });
    vapi.setVolume(1);
    vapiRef.current = vapi;

    // Ensure remote assistant audio plays unmuted at full volume (handles iframe/browser policies)
    vapi.on("audio", (player) => {
      player.muted = false;
      player.volume = 1;
      console.info("[Vapi] Audio element attached:", {
        muted: player.muted,
        volume: player.volume,
        paused: player.paused,
        readyState: player.readyState,
        hasSrcObject: Boolean(player.srcObject),
      });
      void player.play().catch((err) => {
        console.warn("[Vapi] Audio autoplay prevented:", err);
      });
    });

    vapi.on("local-audio-level-observer-error", (err) => {
      console.warn("[Vapi] Local audio level observer error:", err);
    });

    // --- Call lifecycle ---
    vapi.on("call-start", () => {
      console.info("[Vapi] call-start");
      isStartingRef.current = false;
      vapi.setVolume(1);
      setCallState("listening");
      setIsMuted(false);
      setVolumeLevel(0);
      setLocalVolumeLevel(0);
    });

    vapi.on("call-end", () => {
      isStartingRef.current = false;
      currentTurnIdRef.current = 0; // reset turn tracking
      reportCallEnded(endedErrorReasonRef.current ?? "customer-ended-call");
      activeVapiCallIdRef.current = null;
      callStartedAtRef.current = null;
      setCallState((prev) =>
        prev === "error" || endedErrorReasonRef.current ? "error" : "ended"
      );
      setVolumeLevel(0);
      setLocalVolumeLevel(0);
      setLiveTranscript("");
    });

    // Granular start-progress events (available in SDK v2.x/v3.x)
    vapi.on("call-start-progress", (event) => {
      console.info("[Vapi] call-start-progress:", event.stage, event.status, event.metadata ?? "");
      if (event.status === "started") {
        setCallState("connecting");
      }
    });

    vapi.on("call-start-failed", (event) => {
      console.warn("[Vapi] call-start-failed:", event);
      isStartingRef.current = false;
      setErrorMessage(event.error ?? "Failed to connect. Please try again.");
      setCallState("error");
    });

    // --- Audio levels ---
    vapi.on("volume-level", (level) => {
      setVolumeLevel(level);
    });

    vapi.on("local-volume-level", (level) => {
      setLocalVolumeLevel(level);
    });

    // --- Speech state with turn-ID guard ---
    vapi.on("speech-start", () => {
      // Assign a new turn ID when assistant starts a new utterance
      currentTurnIdRef.current = nextTurnId();
      setCallState("speaking");
    });

    vapi.on("speech-end", () => {
      setCallState((prev) => {
        // Only transition back to listening if we were speaking
        if (prev === "speaking") return "listening";
        return prev;
      });
    });

    // --- Interruption handling ---
    // Vapi fires "user-interrupted" when barge-in is detected.
    // We invalidate the current turn ID to prevent any late-arriving TTS
    // audio chunks from the previous response from playing.
    vapi.on("message", (message) => {
      if (message.type === "status-update" && message.status === "ended") {
        const endedReason =
          typeof message.endedReason === "string" ? message.endedReason : "";
        reportCallEnded(endedReason || "customer-ended-call");
        const normalEndReasons = new Set([
          "customer-ended-call",
          "assistant-ended-call",
          "exceeded-max-duration",
        ]);
        if (!endedReason || normalEndReasons.has(endedReason)) {
          return;
        }

        console.warn("[Vapi] Call ended with reason:", endedReason, message);

        if (endedReason === "silence-timed-out") {
          const timeoutMsg =
            "Call ended due to silence timeout (no speech detected). Check your microphone input and click Start Voice Call to try again.";
          endedErrorReasonRef.current = timeoutMsg;
          setErrorMessage(timeoutMsg);
          setCallState("error");
          return;
        }

        const friendlyReason =
          endedReason === "call.start.error-subscription-insufficient-credits"
            ? "Voice call could not start: insufficient Vapi account credits."
            : endedReason === "assistant-not-found" ||
                endedReason === "assistant-not-valid"
              ? "Voice assistant not found or invalid. Check the Assistant ID in Customization."
              : endedReason === "assistant-did-not-receive-customer-audio"
                ? "Call ended because no microphone audio reached Vapi. Check your browser microphone input and try again."
                : `Voice call ended: ${endedReason}`;
        endedErrorReasonRef.current = friendlyReason;
        setErrorMessage(friendlyReason);
        setCallState("error");
        return;
      }

      if (message.type === "user-interrupted") {
        // Invalidate current turn — stale speech-start events from the old
        // turn are now orphaned and will not update call state.
        currentTurnIdRef.current = nextTurnId();
        // Immediately transition to listening state
        setCallState("listening");
        setLiveTranscript("");
        return;
      }

      if (message.type !== "transcript") return;

      const role: "user" | "assistant" =
        message.role === "user" ? "user" : "assistant";

      if (message.transcriptType === "partial") {
        // Show live streaming text (user's voice)
        setLiveTranscript(message.transcript ?? "");
      } else if (message.transcriptType === "final") {
        // Commit final transcript, clear live
        setLiveTranscript("");
        setTranscript((prev) => [
          ...prev,
          { role, text: message.transcript ?? "" },
        ]);
      }
    });

    // --- Errors ---
    vapi.on("error", (error) => {
      isStartingRef.current = false;
      const errObj =
        error && typeof error === "object"
          ? (error as Record<string, any>)
          : null;
      const candidates = [
        errObj?.error?.errorMsg,
        errObj?.error?.error?.msg,
        errObj?.error?.error?.message,
        errObj?.error?.msg,
        errObj?.error?.message,
        errObj?.errorMsg,
        errObj?.message,
      ];
      const stringMsg = candidates.find(
        (candidate): candidate is string =>
          typeof candidate === "string" && candidate.trim().length > 0
      );
      const errorType = errObj?.type ?? errObj?.error?.type;
      if (errorType === "audio-start-failed") {
        console.warn("[Vapi] Assistant audio playback failed:", error);
        setErrorMessage(
          "Your browser blocked assistant audio playback. Ensure this tab is unmuted and autoplay is allowed, then click Try Again."
        );
        setCallState("error");
        return;
      }
      const hasDetails = Boolean(
        stringMsg || errorType || typeof error === "string"
      );

      const message =
        typeof error === "string"
          ? error
          : stringMsg ??
            (errorType === "ejected" || errObj?.action === "error" || errObj?.error?.action === "error"
              ? "Voice session ended unexpectedly. Please check your Vapi assistant configuration and try again."
              : "An error occurred during the voice call.");

      if (hasDetails) {
        console.warn("[Vapi] Error:", message, error);
      } else {
        console.warn("[Vapi] Call error event received without details.");
      }

      const resolvedMessage =
        endedErrorReasonRef.current ?? message;

      setErrorMessage(resolvedMessage);
      setCallState("error");
    });

    // Cleanup on unmount
    return () => {
      reportCallEnded("customer-ended-call");
      vapi.stop();
      vapiRef.current = null;
    };
  }, [effectiveApiKey, reportCallEnded]); // reinitialize if key changes

  // ---------------------------------------------------------------------------
  // Build AssistantOverrides from org voiceConfig
  // ---------------------------------------------------------------------------
  const buildAssistantOverrides = useCallback(() => {
    const variableValues: Record<string, string> = {};
    if (conversationId) variableValues.conversationId = conversationId;
    if (organizationId) variableValues.organizationId = organizationId;

    const overrides: Record<string, unknown> =
      Object.keys(variableValues).length > 0 ? { variableValues } : {};

    if (!voiceConfig) return Object.keys(overrides).length > 0 ? overrides : undefined;

    // Update active language for UI display
    setActiveLanguage(voiceConfig.transcriberLanguage ?? "en");

    // Only send voice/transcriber/speaking-plan overrides when ElevenLabs is
    // connected for this org. Per Vapi docs, public-key web calls restrict
    // non-variableValues overrides and unconfigured "11labs" overrides (or
    // preset names like "rachel") fail the pipeline and eject the Daily room.
    const canUseElevenLabsOverrides = Boolean(voiceConfig.hasElevenLabsPlugin);
    if (!canUseElevenLabsOverrides) {
      return Object.keys(overrides).length > 0 ? overrides : undefined;
    }

    // --- TTS: ElevenLabs voice override ---
    if (voiceConfig.elevenLabsVoiceId) {
      const voiceIdLower = voiceConfig.elevenLabsVoiceId.toLowerCase();
      const normalizedVoiceId =
        voiceIdLower === "sarah"
          ? "EXAVITQu4vr4xnSDxMaL"
          : voiceIdLower === "rachel"
            ? "21m00Tcm4TlvDq8ikWAM"
            : voiceConfig.elevenLabsVoiceId;
      overrides.voice = {
        provider: "11labs",
        voiceId: normalizedVoiceId,
        model: voiceConfig.elevenLabsModel ?? "eleven_turbo_v2_5",
        stability: voiceConfig.elevenLabsStability ?? 0.5,
        similarityBoost: voiceConfig.elevenLabsSimilarityBoost ?? 0.8,
        speed: voiceConfig.elevenLabsSpeed ?? 1.0,
        optimizeStreamingLatency: voiceConfig.elevenLabsOptimizeStreamingLatency ?? 3,
        // Multilingual model supports language enforcement (Turbo v2.5+)
        ...(voiceConfig.transcriberLanguage &&
          ["eleven_turbo_v2_5", "eleven_flash_v2_5"].includes(voiceConfig.elevenLabsModel ?? "") && {
            language: voiceConfig.transcriberLanguage,
          }),
      };
    }

    // --- STT: ElevenLabs Scribe transcriber ---
    if (voiceConfig.transcriberProvider === "11labs") {
      overrides.transcriber = {
        provider: "11labs",
        model: "scribe_v1",
        language: voiceConfig.transcriberLanguage ?? "en",
      };
    }

    // --- Interruption / barge-in: stopSpeakingPlan ---
    overrides.stopSpeakingPlan = {
      numWords: voiceConfig.interruptionNumWords ?? 0,
      voiceSeconds: voiceConfig.interruptionVoiceSeconds ?? 0.2,
      backoffSeconds: voiceConfig.interruptionBackoffSeconds ?? 1,
      // Background noise guard: common filler words that should NOT interrupt
      acknowledgementPhrases: ["okay", "yeah", "right", "uh-huh", "mm-hmm", "sure", "alright"],
      // Phrases that always interrupt immediately — user clearly wants to stop
      interruptionPhrases: ["stop", "wait", "no", "actually", "hold on", "never mind", "forget it"],
    };

    // --- Turn-taking: startSpeakingPlan ---
    overrides.startSpeakingPlan = {
      waitSeconds: voiceConfig.startSpeakingWaitSeconds ?? 0.4,
      // For English: use LiveKit smart endpointing plan (smartEndpointingEnabled is deprecated)
      ...(voiceConfig.transcriberLanguage === "en" && {
        smartEndpointingPlan: { provider: "livekit" },
      }),
    };

    return Object.keys(overrides).length > 0 ? overrides : undefined;
  }, [voiceConfig, conversationId, organizationId]);

  // ---------------------------------------------------------------------------
  // Start call
  // ---------------------------------------------------------------------------
  const startCall = useCallback(async () => {
    const assistantId =
      widgetSettings?.vapiSettings?.assistantId ||
      process.env.NEXT_PUBLIC_VAPI_ASSISTANT_ID;

    if (!effectiveApiKey || !assistantId) {
      setErrorMessage(
        "Vapi Voice is not configured. Please add your Vapi Public Key and Assistant ID in dashboard settings or .env file."
      );
      setCallState("error");
      return;
    }

    const vapi = vapiRef.current;
    if (!vapi) {
      setErrorMessage("Vapi client initialization failed. Please refresh the page.");
      setCallState("error");
      return;
    }

    // Guard against duplicate starts
    if (
      isStartingRef.current ||
      callState === "connecting" ||
      callState === "connected" ||
      callState === "listening" ||
      callState === "speaking"
    ) {
      return;
    }

    // Reset state
    endedErrorReasonRef.current = null;
    setErrorMessage(null);
    setTranscript([]);
    setLiveTranscript("");
    currentTurnIdRef.current = 0;

    // Step 1: Request microphone permission explicitly for better UX, then release
    // the preflight stream immediately so Vapi/Daily can open the mic cleanly.
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setErrorMessage(
        "Microphone access is unavailable in this browser context. Please use HTTPS or localhost."
      );
      setCallState("error");
      return;
    }

    setCallState("requesting-microphone");
    let preflightStream: MediaStream | null = null;
    try {
      preflightStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (micErr) {
      const errName = micErr instanceof Error ? micErr.name : "";
      const errMsg = micErr instanceof Error ? micErr.message.toLowerCase() : "";
      if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
        setErrorMessage(
          "No microphone detected. Please connect a microphone and try again."
        );
      } else if (errName === "NotReadableError" || errName === "TrackStartError") {
        setErrorMessage(
          "Microphone is in use by another app or unavailable. Close other apps using the mic and try again."
        );
      } else if (errMsg.includes("system")) {
        setErrorMessage(
          "Microphone access is blocked by your OS privacy settings. Enable Microphone access for your browser in System Settings and try again."
        );
      } else {
        let permState: PermissionState | null = null;
        try {
          if (navigator.permissions?.query) {
            const status = await navigator.permissions.query({
              name: "microphone" as PermissionName,
            });
            permState = status.state;
          }
        } catch {
          // Permissions API query for microphone is not supported in all browsers
        }

        const isInIframe =
          typeof window !== "undefined" && window.self !== window.top;

        if (permState === "denied") {
          setErrorMessage(
            "Microphone is set to Block in browser site settings. Click the site settings icon in the address bar, click Reset permission (or change Microphone to Ask/Allow), reload, and try again."
          );
        } else if (isInIframe && errMsg.includes("policy")) {
          setErrorMessage(
            "Microphone access is blocked by the host page's Permissions-Policy. Enable microphone permission on the parent page or iframe."
          );
        } else {
          setErrorMessage(
            "Microphone access denied. Please allow microphone access when prompted by your browser (or check browser site settings) and try again."
          );
        }
      }
      setCallState("error");
      return;
    } finally {
      preflightStream?.getTracks().forEach((track) => track.stop());
    }

    // Step 2: Start Vapi call with ElevenLabs voice + Scribe overrides
    isStartingRef.current = true;
    setCallState("connecting");

    try {
      const assistantOverrides = buildAssistantOverrides();
      const startedCall = await vapi.start(
        assistantId,
        assistantOverrides ?? undefined
      );
      if (startedCall?.id && conversationId && contactSessionId) {
        activeVapiCallIdRef.current = startedCall.id;
        callStartedAtRef.current = Date.now();
        hasReportedEndRef.current = false;
        void registerVoiceCall({
          conversationId,
          contactSessionId,
          vapiCallId: startedCall.id,
        }).catch((err) => {
          console.warn("[Vapi] Failed to register live call ID:", err);
        });
      }
    } catch (err) {
      isStartingRef.current = false;
      const message =
        err instanceof Error ? err.message : "Failed to start call. Please try again.";
      const resolvedMessage =
        endedErrorReasonRef.current ?? message;

      setErrorMessage(resolvedMessage);
      setCallState("error");
    }
  }, [
    widgetSettings?.vapiSettings?.assistantId,
    vapiSecrets,
    callState,
    contactSessionId,
    conversationId,
    organizationId,
    effectiveApiKey,
    buildAssistantOverrides,
    registerVoiceCall,
  ]);

  // ---------------------------------------------------------------------------
  // End call
  // ---------------------------------------------------------------------------
  const endCall = useCallback(() => {
    const vapi = vapiRef.current;
    if (!vapi) return;

    setCallState("ending");
    setLiveTranscript("");
    // Invalidate current turn to prevent any stale audio from resuming
    currentTurnIdRef.current = nextTurnId();

    // Persist final transcript to Convex conversation if we have context
    const finalTranscript = transcriptRef.current;
    if (
      finalTranscript.length > 0 &&
      conversationId &&
      contactSessionId
    ) {
      void (async () => {
        try {
          // Transcript is already reflected in Vapi's call-end webhook.
          // UI-level local transcript is displayed in widget regardless.
        } catch {
          // Non-fatal
        }
      })();
    }

    // Immediately notify backend so admin dashboard transitions to Call Ended + Summary
    reportCallEnded("customer-ended-call");
    activeVapiCallIdRef.current = null;
    callStartedAtRef.current = null;

    vapi.stop();
  }, [reportCallEnded]);

  // ---------------------------------------------------------------------------
  // Toggle mute
  // ---------------------------------------------------------------------------
  const toggleMute = useCallback(() => {
    const vapi = vapiRef.current;
    if (!vapi) return;
    if (callState !== "connected" && callState !== "listening" && callState !== "speaking" && callState !== "muted") {
      return;
    }

    const nextMuted = !isMuted;
    vapi.setMuted(nextMuted);
    setIsMuted(nextMuted);

    if (nextMuted) {
      setCallState("muted");
    } else {
      setCallState("listening");
    }
  }, [isMuted, callState]);

  // ---------------------------------------------------------------------------
  // Retry call
  // ---------------------------------------------------------------------------
  const retryCall = useCallback(async () => {
    const vapi = vapiRef.current;
    const wasActive =
      vapi &&
      (callState === "connected" ||
        callState === "listening" ||
        callState === "speaking" ||
        callState === "muted");
    if (wasActive) {
      vapi.stop();
    }
    setCallState("idle");
    setErrorMessage(null);
    setTranscript([]);
    setLiveTranscript("");
    currentTurnIdRef.current = 0;
    if (wasActive) {
      await new Promise((r) => setTimeout(r, 300));
    }
    await startCall();
  }, [callState, startCall]);

  // ---------------------------------------------------------------------------
  // Auto-transition "ended" → "idle" after a brief pause
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (callState !== "ended") return;
    const timer = setTimeout(() => {
      setCallState("idle");
    }, 2000);
    return () => clearTimeout(timer);
  }, [callState]);

  return {
    callState,
    isMuted,
    volumeLevel,
    localVolumeLevel,
    transcript,
    liveTranscript,
    errorMessage,
    activeLanguage,
    startCall,
    endCall,
    toggleMute,
    retryCall,
  };
};