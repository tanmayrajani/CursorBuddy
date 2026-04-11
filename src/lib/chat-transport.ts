import { isElectronEnvironment } from "./is-electron";

export interface InferenceChunk {
  type: "thinking" | "text" | "done" | "error";
  text?: string;
  error?: string;
}

export interface TranscriptData {
  text: string;
  isFinal: boolean;
}

export interface SpeakResult {
  ok: boolean;
  audioBase64?: string;
  mimeType?: string;
}

export interface RunInferenceParams {
  transcript: string;
  provider?: string;
  model?: string;
  attachments?: string[];
  voiceMode?: boolean;
}

export interface ChatTransport {
  onInferenceChunk: (callback: (chunk: InferenceChunk) => void) => () => void;
  onTranscript: (callback: (data: TranscriptData) => void) => () => void;
  runInference: (params: RunInferenceParams) => void;
  speak: (text: string) => Promise<SpeakResult | null>;
}

export function createUnavailableChatTransport(
  message = "Chat transport is not configured for this environment."
): ChatTransport {
  const inferenceListeners = new Set<(chunk: InferenceChunk) => void>();
  const transcriptListeners = new Set<(data: TranscriptData) => void>();

  return {
    onInferenceChunk(callback) {
      inferenceListeners.add(callback);
      return () => inferenceListeners.delete(callback);
    },

    onTranscript(callback) {
      transcriptListeners.add(callback);
      return () => transcriptListeners.delete(callback);
    },

    runInference() {
      queueMicrotask(() => {
        inferenceListeners.forEach((listener) =>
          listener({ type: "error", error: message })
        );
      });
    },

    async speak() {
      return null;
    },
  };
}

export function createElectronChatTransport(): ChatTransport {
  return {
    onInferenceChunk(callback) {
      if (!isElectronEnvironment() || !window.electronAPI?.onInferenceChunk) {
        return () => {};
      }

      return window.electronAPI.onInferenceChunk(
        (chunk: { type: string; text?: string; error?: string }) => {
          callback(chunk as InferenceChunk);
        }
      );
    },

    onTranscript(callback) {
      if (!isElectronEnvironment() || !window.electronAPI?.onTranscript) {
        return () => {};
      }

      return window.electronAPI.onTranscript(callback);
    },

    runInference(params) {
      if (!isElectronEnvironment()) return;
      window.electronAPI?.runInference?.(params);
    },

    async speak(text) {
      if (!isElectronEnvironment() || !window.electronAPI?.speak) return null;
      return window.electronAPI.speak(text);
    },
  };
}

export function getDefaultChatTransport(): ChatTransport {
  return isElectronEnvironment()
    ? createElectronChatTransport()
    : createUnavailableChatTransport();
}
