import { isElectronEnvironment } from "./is-electron";

export interface InferenceChunk {
  type: "thinking" | "text" | "done" | "error";
  text?: string;
  error?: string;
  requestId?: string;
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
  sessionId?: string;
  requestId?: string;
  deliveryMode?: "enqueue" | "immediate";
}

export interface ChatTransportDomSnippet {
  text: string;
  html?: string;
  selector?: string;
  x?: number;
  y?: number;
}

export interface ChatTransportScreenshot {
  data: string;
  mimeType: string;
  width?: number;
  height?: number;
}

export interface ChatTransportContext {
  route?: string;
  workflow?: string;
  appState?: Record<string, unknown>;
  selectedText?: string;
  domSnippets?: ChatTransportDomSnippet[];
  screenshot?: ChatTransportScreenshot;
}

export interface ChatTransport {
  onInferenceChunk: (callback: (chunk: InferenceChunk) => void) => () => void;
  onTranscript: (callback: (data: TranscriptData) => void) => () => void;
  runInference: (params: RunInferenceParams) => void;
  speak: (text: string) => Promise<SpeakResult | null>;
}

export interface HttpChatTransportOptions {
  endpoint: string;
  sessionId?: string | (() => string);
  getContext?: () => ChatTransportContext | Promise<ChatTransportContext | undefined> | undefined;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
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

export function createHttpChatTransport(
  options: HttpChatTransportOptions
): ChatTransport {
  const inferenceListeners = new Set<(chunk: InferenceChunk) => void>();
  const transcriptListeners = new Set<(data: TranscriptData) => void>();
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    onInferenceChunk(callback) {
      inferenceListeners.add(callback);
      return () => inferenceListeners.delete(callback);
    },

    onTranscript(callback) {
      transcriptListeners.add(callback);
      return () => transcriptListeners.delete(callback);
    },

    runInference(params) {
      void (async () => {
        try {
          const context = await options.getContext?.();
          const response = await fetchImpl(options.endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(options.headers ?? {}),
            },
            body: JSON.stringify({
              sessionId:
                params.sessionId ??
                (typeof options.sessionId === "function"
                  ? options.sessionId()
                  : options.sessionId ?? crypto.randomUUID()),
              transcript: params.transcript,
              attachments: params.attachments,
              requestId: params.requestId,
              mode: params.deliveryMode,
              context,
              voice: {
                input: params.voiceMode ? "microphone" : "text",
              },
            }),
          });

          if (!response.ok) {
            const text = await response.text();
            throw new Error(text || `HTTP ${response.status}`);
          }

          const emit = (chunk: InferenceChunk) => {
            inferenceListeners.forEach((listener) => listener(chunk));
          };

          if (!response.body) {
            const payload = await response.json();
            const items = Array.isArray(payload) ? payload : [payload];
            for (const item of items) {
              if (item?.type === "text" && typeof item.text === "string") {
                emit({ type: "text", text: item.text, requestId: params.requestId });
              } else if (item?.type === "error" && typeof item.error === "string") {
                emit({ type: "error", error: item.error, requestId: params.requestId });
              } else if (item?.type === "done") {
                emit({ type: "done", requestId: params.requestId });
              }
            }
            return;
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;

              const event = JSON.parse(trimmed) as
                | { type: "text"; text: string }
                | { type: "done" }
                | { type: "error"; error: string };

              if (event.type === "text") {
                emit({ type: "text", text: event.text, requestId: params.requestId });
              } else if (event.type === "error") {
                emit({ type: "error", error: event.error, requestId: params.requestId });
              } else if (event.type === "done") {
                emit({ type: "done", requestId: params.requestId });
              }
            }
          }

          const finalLine = buffer.trim();
          if (!finalLine) return;

          const event = JSON.parse(finalLine) as
            | { type: "text"; text: string }
            | { type: "done" }
            | { type: "error"; error: string };

          if (event.type === "text") {
            emit({ type: "text", text: event.text, requestId: params.requestId });
          } else if (event.type === "error") {
            emit({ type: "error", error: event.error, requestId: params.requestId });
          } else if (event.type === "done") {
            emit({ type: "done", requestId: params.requestId });
          }
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "Failed to reach chat service.";
          inferenceListeners.forEach((listener) =>
            listener({ type: "error", error: message, requestId: params.requestId })
          );
        }
      })();
    },

    async speak() {
      return null;
    },
  };
}

export function getDefaultChatTransport(): ChatTransport {
  return isElectronEnvironment()
    ? createElectronChatTransport()
    : createUnavailableChatTransport();
}
