/**
 * Chat IPC Hook
 *
 * Encapsulates all direct window.electronAPI access for the chat panel:
 *   - Inference chunk streaming (onInferenceChunk)
 *   - Speech-to-text transcripts (onTranscript)
 *   - Triggering inference (runInference)
 *   - Text-to-speech (speak)
 *
 * ChatPanel uses this hook instead of touching electronAPI directly.
 */

import { useEffect, useCallback } from "react";
import { useMemo } from "react";
import {
  getDefaultChatTransport,
  type ChatTransport,
  type InferenceChunk,
  type RunInferenceParams,
  type SpeakResult,
  type TranscriptData,
} from "../lib/chat-transport";

// ── Types ─────────────────────────────────────────────────────

interface UseChatIPCOptions {
  /** Called for each inference chunk from the main process */
  onInferenceChunk: (chunk: InferenceChunk) => void;
  /** Called when a speech-to-text transcript arrives */
  onTranscript: (data: TranscriptData) => void;
  /** Optional transport override for web/embed usage */
  transport?: ChatTransport;
}

interface UseChatIPCReturn {
  /** Trigger an inference run via Electron IPC */
  runInference: (params: { transcript: string }) => void;
  /** Request TTS via Electron IPC. Returns null if not available. */
  speak: (text: string) => Promise<SpeakResult | null>;
}

export function useChatIPC(options: UseChatIPCOptions): UseChatIPCReturn {
  const transport = useMemo(
    () => options.transport ?? getDefaultChatTransport(),
    [options.transport]
  );

  // ── Listen for inference chunks ───────────────────────────
  useEffect(() => {
    return transport.onInferenceChunk(options.onInferenceChunk);
  }, [options.onInferenceChunk, transport]);

  // ── Listen for STT transcripts ────────────────────────────
  useEffect(() => {
    return transport.onTranscript(options.onTranscript);
  }, [options.onTranscript, transport]);

  // ── Outgoing IPC calls ────────────────────────────────────

  const runInference = useCallback((params: RunInferenceParams) => {
    transport.runInference(params);
  }, [transport]);

  const speak = useCallback(async (text: string): Promise<SpeakResult | null> => {
    return transport.speak(text);
  }, [transport]);

  return { runInference, speak };
}
