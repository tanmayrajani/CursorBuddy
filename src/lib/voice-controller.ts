type SpeechRecognitionErrorCode =
  | "aborted"
  | "audio-capture"
  | "bad-grammar"
  | "language-not-supported"
  | "network"
  | "no-speech"
  | "not-allowed"
  | "phrases-not-supported"
  | "service-not-allowed";

interface SpeechRecognitionResultAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length?: number;
  [index: number]: SpeechRecognitionResultAlternativeLike;
}

interface SpeechRecognitionEventLike {
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  readonly error: SpeechRecognitionErrorCode | string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface SpeechRecognitionCtorLike {
  new (): SpeechRecognitionLike;
}

interface SpeechSynthesisUtteranceLike {
  lang: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  voice?: SpeechSynthesisVoiceLike | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

interface SpeechSynthesisUtteranceCtorLike {
  new (text: string): SpeechSynthesisUtteranceLike;
}

interface SpeechSynthesisVoiceLike {
  name: string;
  lang: string;
  default?: boolean;
  localService?: boolean;
}

interface SpeechSynthesisLike {
  cancel(): void;
  speak(utterance: SpeechSynthesisUtterance): void;
  getVoices?: () => SpeechSynthesisVoiceLike[];
  addEventListener?: (type: "voiceschanged", listener: () => void) => void;
  removeEventListener?: (type: "voiceschanged", listener: () => void) => void;
}

export interface VoiceController {
  startListening(options?: VoiceStartListeningOptions): Promise<void>;
  stopListening(): Promise<string | null>;
  speak(text: string): Promise<void>;
  onListeningResult?(
    callback: (result: VoiceListeningResult) => void
  ): () => void;
}

export interface VoiceStartListeningOptions {
  keepAliveDuringPauses?: boolean;
}

export interface VoiceListeningResult {
  transcript: string | null;
  error?: Error;
}

export interface BrowserVoiceControllerOptions {
  lang?: string;
  SpeechRecognitionCtor?: SpeechRecognitionCtorLike;
  speechSynthesisImpl?: SpeechSynthesisLike;
  SpeechSynthesisUtteranceCtor?: SpeechSynthesisUtteranceCtorLike;
}

export function createBrowserVoiceController(
  options: BrowserVoiceControllerOptions = {}
): VoiceController {
  let recognition: SpeechRecognitionLike | null = null;
  let recognitionCtor: SpeechRecognitionCtorLike | null = null;
  let currentSegmentTranscript = "";
  let transcriptSegments: string[] = [];
  let keepAliveDuringPauses = false;
  let pendingStop:
    | {
        resolve: (transcript: string | null) => void;
        reject: (error: Error) => void;
      }
    | null = null;
  let pendingStopError: Error | null = null;
  const listeningResultListeners = new Set<
    (result: VoiceListeningResult) => void
  >();

  const emitListeningResult = (result: VoiceListeningResult) => {
    listeningResultListeners.forEach((listener) => listener(result));
  };

  const getCombinedTranscript = () => {
    const transcript = transcriptSegments.join(" ").replace(/\s{2,}/g, " ").trim();
    return transcript || null;
  };

  const clearSession = () => {
    recognition = null;
    currentSegmentTranscript = "";
    transcriptSegments = [];
    keepAliveDuringPauses = false;
    recognitionCtor = null;
    pendingStop = null;
    pendingStopError = null;
  };

  const beginRecognition = (): Promise<void> => {
    if (!recognitionCtor) {
      return Promise.reject(
        new Error("Speech recognition is not available in this browser.")
      );
    }

    recognition = new recognitionCtor();
    currentSegmentTranscript = "";

    recognition.lang = options.lang ?? "en-US";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    return new Promise<void>((resolve, reject) => {
      let settled = false;

      recognition!.onstart = () => {
        settled = true;
        resolve();
      };

      recognition!.onresult = (event) => {
        currentSegmentTranscript = extractFinalTranscript(event.results);
      };

      recognition!.onerror = (event) => {
        const normalizedError = normalizeRecognitionError(event.error);
        if (event.error === "no-speech") {
          pendingStopError = null;
          return;
        }

        pendingStopError = normalizedError;
        if (!settled) {
          settled = true;
          clearSession();
          reject(normalizedError);
        }
      };

      recognition!.onend = () => {
        const segmentTranscript = currentSegmentTranscript.trim();
        const stop = pendingStop;
        const pendingError = pendingStopError;

        if (segmentTranscript) {
          transcriptSegments.push(segmentTranscript);
        }

        recognition = null;
        currentSegmentTranscript = "";
        pendingStop = null;
        pendingStopError = null;

        if (stop) {
          const transcript = getCombinedTranscript();
          clearSession();

          if (pendingError) {
            stop.reject(pendingError);
            return;
          }

          stop.resolve(transcript);
          return;
        }

        if (keepAliveDuringPauses && !pendingError) {
          void beginRecognition().catch((error) => {
            const normalizedError =
              error instanceof Error ? error : new Error("Voice input failed.");
            clearSession();
            emitListeningResult({ transcript: null, error: normalizedError });
          });
          return;
        }

        const transcript = getCombinedTranscript();
        clearSession();
        emitListeningResult(
          pendingError
            ? { transcript: null, error: pendingError }
            : { transcript }
        );
      };

      try {
        recognition!.start();
      } catch (error) {
        clearSession();
        settled = true;
        reject(
          error instanceof Error ? error : new Error("Voice input could not start.")
        );
      }
    });
  };

  return {
    async startListening(startOptions = {}) {
      recognitionCtor = resolveSpeechRecognitionCtor(options);
      if (!recognitionCtor) {
        throw new Error("Speech recognition is not available in this browser.");
      }

      transcriptSegments = [];
      currentSegmentTranscript = "";
      pendingStop = null;
      pendingStopError = null;
      keepAliveDuringPauses = startOptions.keepAliveDuringPauses === true;

      await beginRecognition();
    },

    async stopListening() {
      if (!recognition) return null;

      return new Promise<string | null>((resolve, reject) => {
        pendingStop = { resolve, reject };

        try {
          recognition!.stop();
        } catch (error) {
          const normalizedError =
            error instanceof Error ? error : new Error("Voice input could not stop.");
          recognition = null;
          pendingStop = null;
          reject(normalizedError);
        }
      });
    },

    async speak(text: string) {
      const spokenText = normalizeSpeechText(text);
      if (!spokenText) return;

      const speechSynthesisImpl = options.speechSynthesisImpl ?? window.speechSynthesis;
      const SpeechSynthesisUtteranceCtor =
        options.SpeechSynthesisUtteranceCtor ?? window.SpeechSynthesisUtterance;

      if (!speechSynthesisImpl || !SpeechSynthesisUtteranceCtor) {
        throw new Error("Speech synthesis is not available in this browser.");
      }

      const voices = await resolveSpeechSynthesisVoices(speechSynthesisImpl);

      await new Promise<void>((resolve, reject) => {
        const utterance = new SpeechSynthesisUtteranceCtor(spokenText);
        utterance.lang = options.lang ?? "en-US";
        utterance.rate = 0.96;
        utterance.pitch = 1;
        utterance.volume = 1;
        utterance.voice = selectBestVoice(voices, utterance.lang);
        utterance.onend = () => resolve();
        utterance.onerror = () => reject(new Error("Speech playback failed."));

        speechSynthesisImpl.cancel();
        speechSynthesisImpl.speak(
          utterance as unknown as SpeechSynthesisUtterance
        );
      });
    },

    onListeningResult(callback) {
      listeningResultListeners.add(callback);
      return () => listeningResultListeners.delete(callback);
    },
  };
}

function resolveSpeechRecognitionCtor(
  options: BrowserVoiceControllerOptions
): SpeechRecognitionCtorLike | null {
  if ("SpeechRecognitionCtor" in options) {
    return options.SpeechRecognitionCtor ?? null;
  }

  if (typeof window === "undefined") return null;

  const browserWindow = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtorLike;
    webkitSpeechRecognition?: SpeechRecognitionCtorLike;
  };

  return (
    browserWindow.SpeechRecognition ??
    browserWindow.webkitSpeechRecognition ??
    null
  );
}

function extractFinalTranscript(results: ArrayLike<SpeechRecognitionResultLike>): string {
  const parts: string[] = [];

  for (const result of Array.from(results)) {
    if (!result?.isFinal) continue;
    const alternative = result[0];
    if (alternative?.transcript) {
      parts.push(alternative.transcript);
    }
  }

  return parts.join(" ").trim();
}

function normalizeRecognitionError(errorCode: string): Error {
  switch (errorCode) {
    case "not-allowed":
    case "service-not-allowed":
      return new Error("Microphone access was denied.");
    case "audio-capture":
      return new Error("No microphone was available.");
    case "language-not-supported":
      return new Error("This language is not supported for voice input.");
    case "network":
      return new Error("Voice recognition could not reach the network service.");
    default:
      return new Error("Voice input failed.");
  }
}

function normalizeSpeechText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^[\t ]*[-*]\s+/gm, ". ")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function selectBestVoice(
  voices: SpeechSynthesisVoiceLike[],
  language: string
): SpeechSynthesisVoiceLike | null {
  if (voices.length === 0) return null;

  const normalizedLanguage = language.toLowerCase();
  const languagePrefix = normalizedLanguage.split("-")[0];

  const scoredVoices = voices.map((voice) => {
    const voiceLanguage = voice.lang.toLowerCase();
    let score = 0;

    if (voiceLanguage === normalizedLanguage) score += 40;
    else if (voiceLanguage.startsWith(languagePrefix)) score += 25;

    if (voice.localService) score += 10;
    if (voice.default) score += 8;
    if (/(google|natural|enhanced|samantha|alex|victoria|daniel|karen)/i.test(voice.name)) {
      score += 18;
    }

    return { voice, score };
  });

  scoredVoices.sort((left, right) => right.score - left.score);
  return scoredVoices[0]?.voice ?? null;
}

async function resolveSpeechSynthesisVoices(
  speechSynthesisImpl: SpeechSynthesisLike
): Promise<SpeechSynthesisVoiceLike[]> {
  const initialVoices = speechSynthesisImpl.getVoices?.() ?? [];
  if (initialVoices.length > 0) return initialVoices;

  if (!speechSynthesisImpl.addEventListener || !speechSynthesisImpl.removeEventListener) {
    return initialVoices;
  }

  const addEventListener = speechSynthesisImpl.addEventListener.bind(speechSynthesisImpl);
  const removeEventListener =
    speechSynthesisImpl.removeEventListener.bind(speechSynthesisImpl);

  return new Promise<SpeechSynthesisVoiceLike[]>((resolve) => {
    const timeoutId = window.setTimeout(() => {
      removeEventListener("voiceschanged", handleVoicesChanged);
      resolve(speechSynthesisImpl.getVoices?.() ?? []);
    }, 250);

    const handleVoicesChanged = () => {
      window.clearTimeout(timeoutId);
      removeEventListener("voiceschanged", handleVoicesChanged);
      resolve(speechSynthesisImpl.getVoices?.() ?? []);
    };

    addEventListener("voiceschanged", handleVoicesChanged);
  });
}
