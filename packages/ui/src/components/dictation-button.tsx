"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MicIcon, SquareIcon } from "lucide-react";
import { Button } from "@workspace/ui/components/button";
import { cn } from "@workspace/ui/lib/utils";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

interface DictationButtonProps {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  lang?: string;
  className?: string;
  showLabel?: boolean;
}

export const DictationButton = ({
  onTranscript,
  disabled = false,
  lang,
  className,
  showLabel = false,
}: DictationButtonProps) => {
  const [supported, setSupported] = useState(true);
  const [isListening, setIsListening] = useState(false);
  const [errorTip, setErrorTip] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  useEffect(() => {
    setSupported(Boolean(getSpeechRecognitionCtor()));
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore cleanup errors
      }
      recognitionRef.current = null;
    };
  }, []);

  const stopListening = useCallback(() => {
    try {
      recognitionRef.current?.stop();
    } catch {
      // Ignore stop errors
    }
    recognitionRef.current = null;
    setIsListening(false);
  }, []);

  const toggleDictation = useCallback(() => {
    if (disabled) return;

    if (isListening) {
      stopListening();
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setSupported(false);
      setErrorTip("Voice dictation is not supported in this browser");
      return;
    }

    setErrorTip(null);
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = lang || (typeof navigator !== "undefined" ? navigator.language : "en-US");

    recognition.onresult = (event) => {
      const chunks: string[] = [];
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result?.isFinal) {
          const text = result[0]?.transcript?.trim();
          if (text) chunks.push(text);
        }
      }
      if (chunks.length > 0) {
        onTranscriptRef.current(chunks.join(" "));
      }
    };

    recognition.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        setErrorTip("Microphone permission denied for dictation");
      } else if (event.error !== "aborted" && event.error !== "no-speech") {
        setErrorTip("Dictation stopped — please try again");
      }
      setIsListening(false);
      recognitionRef.current = null;
    };

    recognition.onend = () => {
      setIsListening(false);
      recognitionRef.current = null;
    };

    try {
      recognitionRef.current = recognition;
      recognition.start();
      setIsListening(true);
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setErrorTip("Unable to start voice dictation");
    }
  }, [disabled, isListening, lang, stopListening]);

  const title = !supported
    ? "Voice dictation is not supported in this browser"
    : errorTip
      ? errorTip
      : isListening
        ? "Stop dictation"
        : "Dictate message (voice to text)";

  return (
    <Button
      type="button"
      size={showLabel ? "sm" : "icon"}
      variant={isListening ? "destructive" : "ghost"}
      disabled={disabled || !supported}
      onClick={toggleDictation}
      aria-label={title}
      aria-pressed={isListening}
      title={title}
      className={cn(
        showLabel ? "h-8 gap-1.5 px-2.5 text-xs" : "h-8 w-8",
        !isListening && "text-foreground/80 hover:bg-primary/10 hover:text-primary",
        isListening && "animate-pulse",
        className,
      )}
    >
      {isListening ? (
        <SquareIcon className="h-3.5 w-3.5 fill-current" />
      ) : (
        <MicIcon className="h-4 w-4" />
      )}
      {showLabel && <span>{isListening ? "Listening…" : "Dictate"}</span>}
    </Button>
  );
};
