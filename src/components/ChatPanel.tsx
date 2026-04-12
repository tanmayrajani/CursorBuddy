/**
 * Chat Panel
 *
 * Self-contained chat interface for CursorBuddy. Streams AI responses,
 * renders markdown-ish text, shows tool use blocks, and drives the
 * cursor overlay via the event bus.
 *
 * Driven entirely by events — works in both Electron and web embed.
 */

import React, { useState, useRef, useEffect, useCallback } from "react";
import { eventBus } from "../events/event-bus";
import { parsePointingCoordinates } from "../lib/point-tag-parser";
import { DS } from "../lib/design-tokens";
import { useChatIPC } from "../hooks/use-chat-ipc";
import { getSharedShortcutThreadController } from "../lib/shortcut-thread";
import type {
  ChatTransport,
  InferenceChunk,
  RunInferenceParams,
  SpeakResult,
  TranscriptData,
} from "../lib/chat-transport";
import type {
  VoiceController,
  VoiceListeningResult,
} from "../lib/voice-controller";

// ── Types ─────────────────────────────────────────────────

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  isStreaming?: boolean;
  isThinking?: boolean;
  thinkingDurationMs?: number;
}

// ── Styles (derived from design tokens) ───────────────────

const COLORS = {
  bg: DS.colors.background,
  surface: DS.colors.surface1,
  border: `rgba(59, 130, 246, 0.1)`,
  text: DS.colors.textPrimary,
  dim: DS.colors.textSecondary,
  muted: DS.colors.textTertiary,
  blue: DS.colors.cursorBlue,
  userBubble: "rgba(59, 130, 246, 0.15)",
  assistantBubble: "rgba(255, 255, 255, 0.04)",
  mono: "'SF Mono', 'Fira Code', 'Cascadia Code', monospace",
  sans: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
} as const;

/** Style ID for shared chat panel keyframes */
const CHAT_PANEL_STYLE_ID = "cursor-buddy-chat-panel-styles";

// ── Component ─────────────────────────────────────────────

export const ChatPanel: React.FC<{
  height?: number | string;
  transport?: ChatTransport;
  voiceController?: VoiceController;
  mode?: "panel" | "shortcut-voice";
}> = ({
  height,
  transport,
  voiceController,
  mode = "panel",
}) => {
  const shortcutThreadController = getSharedShortcutThreadController();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const streamingTextRef = useRef("");
  const lastRequestModeRef = useRef<"text" | "voice">("text");
  const isListeningRef = useRef(false);
  const bubbleTimeoutRef = useRef<number | null>(null);
  const shortcutRequestUrlRef = useRef<string | null>(null);
  const activeShortcutRequestIdRef = useRef<string | null>(null);
  const thinkingStateRef = useRef<{
    messageId: string | null;
    startedAt: number | null;
    totalMs: number;
  }>({ messageId: null, startedAt: null, totalMs: 0 });
  const isShortcutVoiceMode = mode === "shortcut-voice";

  // ── Inject keyframe styles once on mount ───────────────────
  useEffect(() => {
    if (typeof document === "undefined" || document.getElementById(CHAT_PANEL_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = CHAT_PANEL_STYLE_ID;
    style.textContent = `
      @keyframes cursor-buddy-blink { 0%,50% { opacity:1 } 51%,100% { opacity:0 } }
      @keyframes cursor-buddy-thinking-pulse {
        0%,100% { box-shadow: 0 0 0 0 rgba(59, 130, 246, 0.16); }
        50% { box-shadow: 0 0 0 8px rgba(59, 130, 246, 0); }
      }
    `;
    document.head.appendChild(style);
  }, []);

  // Auto-scroll to bottom on new messages
  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  useEffect(scrollToBottom, [messages, scrollToBottom]);

  // ── Helpers for thinking chip state ─────────────────────────

  const finalizeThinkingChip = useCallback(() => {
    const thinking = thinkingStateRef.current;
    if (!thinking.messageId) return;
    if (thinking.startedAt !== null) {
      thinking.totalMs += Date.now() - thinking.startedAt;
      thinking.startedAt = null;
    }
    if (thinking.totalMs > 0) {
      const { messageId, totalMs } = thinking;
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === messageId
            ? { ...msg, isThinking: false, thinkingDurationMs: totalMs }
            : msg
        )
      );
    }
  }, []);

  const resetThinkingState = useCallback(() => {
    thinkingStateRef.current = { messageId: null, startedAt: null, totalMs: 0 };
  }, []);

  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);

  useEffect(() => {
    return () => {
      if (bubbleTimeoutRef.current !== null) {
        window.clearTimeout(bubbleTimeoutRef.current);
      }
    };
  }, []);

  const settleVoiceVisuals = useCallback((options?: { hideOverlay?: boolean }) => {
    eventBus.emit("voice:audio-level", { level: 0 });
    eventBus.emit("cursor:set-voice-state", { state: "idle" });
    if (isShortcutVoiceMode && options?.hideOverlay !== false) {
      eventBus.emit("cursor:hide");
    }
  }, [isShortcutVoiceMode]);

  const clearShortcutBubble = useCallback((options?: { hideOverlay?: boolean }) => {
    if (!isShortcutVoiceMode) return;

    if (bubbleTimeoutRef.current !== null) {
      window.clearTimeout(bubbleTimeoutRef.current);
      bubbleTimeoutRef.current = null;
    }

    eventBus.emit("cursor:set-bubble-text", { text: "" });
    if (options?.hideOverlay !== false) {
      eventBus.emit("cursor:hide");
    }
  }, [isShortcutVoiceMode]);

  const showShortcutBubble = useCallback((
    text: string,
    options?: {
      hideAfterMs?: number;
      hideOverlayOnDismiss?: boolean;
      onDismiss?: () => void;
    }
  ) => {
    if (!isShortcutVoiceMode) return;

    if (bubbleTimeoutRef.current !== null) {
      window.clearTimeout(bubbleTimeoutRef.current);
      bubbleTimeoutRef.current = null;
    }

    eventBus.emit("cursor:show");
    eventBus.emit("cursor:set-bubble-text", { text });

    if (options?.hideAfterMs) {
      bubbleTimeoutRef.current = window.setTimeout(() => {
        eventBus.emit("cursor:set-bubble-text", { text: "" });
        if (options.hideOverlayOnDismiss !== false) {
          eventBus.emit("cursor:hide");
        }
        bubbleTimeoutRef.current = null;
        options.onDismiss?.();
      }, options.hideAfterMs);
    }
  }, [isShortcutVoiceMode]);

  // Refs for IPC functions to break circular dependency between callbacks and hook
  const speakRef = useRef<(text: string) => Promise<SpeakResult | null>>(
    async () => null
  );

  // ── Inference chunk handler (via IPC hook) ─────────────────
  const handleInferenceChunk = useCallback((chunk: InferenceChunk) => {
    if (
      isShortcutVoiceMode &&
      activeShortcutRequestIdRef.current &&
      chunk.requestId &&
      chunk.requestId !== activeShortcutRequestIdRef.current
    ) {
      return;
    }

    if (chunk.type === "thinking") {
      const thinking = thinkingStateRef.current;
      if (thinking.messageId) {
        if (thinking.startedAt === null) thinking.startedAt = Date.now();
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === thinking.messageId
              ? {
                  ...msg,
                  isThinking: true,
                  thinkingDurationMs:
                    thinking.totalMs > 0 ? thinking.totalMs : msg.thinkingDurationMs,
                }
              : msg
          )
        );
      }
      return;
    }

    if (chunk.type === "text" && chunk.text) {
      finalizeThinkingChip();
      streamingTextRef.current = chunk.text;
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.isStreaming) {
          return [
            ...prev.slice(0, -1),
            { ...last, content: chunk.text!, isThinking: false },
          ];
        }
        return prev;
      });
    } else if (chunk.type === "done") {
      const finalText = streamingTextRef.current;
      finalizeThinkingChip();
      setIsStreaming(false);

      if (isShortcutVoiceMode && activeShortcutRequestIdRef.current) {
        shortcutThreadController.finishRequest({
          requestId: activeShortcutRequestIdRef.current,
          outcome: "success",
        });
        activeShortcutRequestIdRef.current = null;
      }

      // Parse POINT tags and trigger cursor flight
      const parsed = parsePointingCoordinates(finalText);
      if (parsed.coordinate) {
        eventBus.emit("cursor:fly-to", {
          x: parsed.coordinate.x,
          y: parsed.coordinate.y,
          label: parsed.elementLabel || "element",
        });
      }

      // Update the last message to not be streaming, with POINT tag stripped
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.isStreaming) {
          return [
            ...prev.slice(0, -1),
            {
              ...last,
              content: parsed.spokenText,
              isStreaming: false,
              isThinking: false,
            },
          ];
        }
        return prev;
      });

      const spokenText = parsed.spokenText.trim();

      // TTS / spoken response
      if (spokenText) {
        const isShortcutVoiceReply =
          isShortcutVoiceMode &&
          lastRequestModeRef.current === "voice" &&
          shortcutRequestUrlRef.current === window.location.href;

        if (isShortcutVoiceReply) {
          showShortcutBubble(spokenText, {
            hideAfterMs: 5000,
            onDismiss: () => {
              shortcutRequestUrlRef.current = null;
            },
          });
        } else if (isShortcutVoiceMode) {
          shortcutRequestUrlRef.current = null;
        }

        if (voiceController && lastRequestModeRef.current === "voice") {
          eventBus.emit("cursor:set-voice-state", { state: "responding" });
          void voiceController.speak(spokenText)
            .then(() => {
              settleVoiceVisuals({ hideOverlay: !isShortcutVoiceReply });
            })
            .catch(() => {
              settleVoiceVisuals({ hideOverlay: !isShortcutVoiceReply });
            });
          streamingTextRef.current = "";
          resetThinkingState();
          return;
        }

        if (!voiceController) {
          eventBus.emit("cursor:set-voice-state", { state: "responding" });
          speakRef.current(parsed.spokenText)
            .then((result) => {
              if (result?.ok && result.audioBase64) {
                playAudioBase64(result.audioBase64, result.mimeType || "audio/mpeg");
              }
              settleVoiceVisuals({ hideOverlay: !isShortcutVoiceReply });
            })
            .catch(() => {
              console.warn("[ChatPanel] TTS speak() failed, resetting voice state");
              settleVoiceVisuals({ hideOverlay: !isShortcutVoiceReply });
            });
        } else {
          settleVoiceVisuals({ hideOverlay: !isShortcutVoiceReply });
        }
      } else {
        shortcutRequestUrlRef.current = null;
        settleVoiceVisuals();
      }

      streamingTextRef.current = "";
      resetThinkingState();
    } else if (chunk.type === "error") {
      finalizeThinkingChip();
      resetThinkingState();
      setIsStreaming(false);
      if (isShortcutVoiceMode && activeShortcutRequestIdRef.current) {
        shortcutThreadController.finishRequest({
          requestId: activeShortcutRequestIdRef.current,
          outcome: "error",
        });
        activeShortcutRequestIdRef.current = null;
      }
      if (
        isShortcutVoiceMode &&
        lastRequestModeRef.current === "voice" &&
        shortcutRequestUrlRef.current === window.location.href
      ) {
        showShortcutBubble(`Error: ${chunk.error}`, { hideAfterMs: 5000 });
        settleVoiceVisuals({ hideOverlay: false });
      } else {
        settleVoiceVisuals();
      }
      shortcutRequestUrlRef.current = null;
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "system",
          content: `Error: ${chunk.error}`,
          timestamp: Date.now(),
        },
      ]);
    }
  }, [
    finalizeThinkingChip,
    isShortcutVoiceMode,
    resetThinkingState,
    settleVoiceVisuals,
    showShortcutBubble,
    voiceController,
  ]);

  // ── Transcript handler (via IPC hook) ──────────────────────
  // Uses a ref to avoid circular deps: handleTranscript -> sendMessage -> runInference -> useChatIPC
  const sendMessageRef = useRef<(text: string, options?: { voiceMode?: boolean }) => void>(
    () => {}
  );
  const handleTranscript = useCallback((data: TranscriptData) => {
    if (data.isFinal && data.text.trim()) {
      sendMessageRef.current(data.text.trim(), { voiceMode: true });
    }
  }, []);

  // ── Wire up Electron IPC via hook ──────────────────────────
  const { runInference, speak } = useChatIPC({
    onInferenceChunk: handleInferenceChunk,
    onTranscript: handleTranscript,
    transport,
  });

  // ── Send message ──────────────────────────────────────────
  const sendMessage = useCallback(
    (text: string, options?: { voiceMode?: boolean }) => {
      if (!text.trim() || isStreaming) return;
      const isVoiceMessage = options?.voiceMode === true;

      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: text.trim(),
        timestamp: Date.now(),
      };

      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: "",
        timestamp: Date.now(),
        isStreaming: true,
      };

      thinkingStateRef.current = {
        messageId: assistantMsg.id,
        startedAt: null,
        totalMs: 0,
      };

      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setInput("");
      setVoiceError(null);
      setIsStreaming(true);
      streamingTextRef.current = "";
      lastRequestModeRef.current = isVoiceMessage ? "voice" : "text";
      if (isShortcutVoiceMode && isVoiceMessage) {
        shortcutRequestUrlRef.current = window.location.href;
        showShortcutBubble("Thinking...");
      }

      // Set cursor to processing
      eventBus.emit("cursor:set-voice-state", { state: "processing" });

      // Trigger inference via Electron IPC
      const request: RunInferenceParams = isVoiceMessage
        ? { transcript: text.trim(), voiceMode: true }
        : { transcript: text.trim() };

      if (isShortcutVoiceMode && isVoiceMessage) {
        const shortcutRequest = shortcutThreadController.prepareRequest();
        request.sessionId = shortcutRequest.sessionId;
        request.requestId = shortcutRequest.requestId;
        request.deliveryMode = shortcutRequest.deliveryMode;
        activeShortcutRequestIdRef.current = shortcutRequest.requestId;
      }

      runInference(request);
    },
    [isShortcutVoiceMode, isStreaming, runInference, showShortcutBubble]
  );

  // Keep refs in sync so callbacks can call latest versions
  sendMessageRef.current = sendMessage;
  speakRef.current = speak;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage(input);
      }
    },
    [input, sendMessage]
  );

  const handleVoiceListeningResult = useCallback((result: VoiceListeningResult) => {
    isListeningRef.current = false;
    setIsListening(false);

    if (result.error) {
      if (isShortcutVoiceMode) {
        setVoiceError(null);
        shortcutRequestUrlRef.current = null;
        showShortcutBubble(result.error.message, { hideAfterMs: 5000 });
        settleVoiceVisuals({ hideOverlay: false });
      } else {
        setVoiceError(result.error.message);
        settleVoiceVisuals();
      }
      return;
    }

    if (!result.transcript?.trim()) {
      if (isShortcutVoiceMode) {
        setVoiceError(null);
        shortcutRequestUrlRef.current = null;
        showShortcutBubble("I didn't catch that.", { hideAfterMs: 1800 });
        settleVoiceVisuals({ hideOverlay: false });
      } else {
        setVoiceError("I didn't catch that. Try again.");
        settleVoiceVisuals();
      }
      return;
    }

    setVoiceError(null);
    sendMessageRef.current(result.transcript.trim(), { voiceMode: true });
  }, [isShortcutVoiceMode, settleVoiceVisuals, showShortcutBubble]);

  const handleVoiceStart = useCallback(() => {
    if (!voiceController || isListeningRef.current) return;
    if (isStreaming) {
      if (!isShortcutVoiceMode) return;
      shortcutRequestUrlRef.current = null;
      setIsStreaming(false);
      streamingTextRef.current = "";
      resetThinkingState();
      clearShortcutBubble({ hideOverlay: false });
    }

    setVoiceError(null);
    isListeningRef.current = true;
    setIsListening(true);
    if (isShortcutVoiceMode) {
      eventBus.emit("cursor:show");
      showShortcutBubble("Listening...");
    }
    eventBus.emit("cursor:set-voice-state", { state: "listening" });

    void voiceController.startListening({ keepAliveDuringPauses: true }).catch((error) => {
      handleVoiceListeningResult({
        transcript: null,
        error: error instanceof Error ? error : new Error("Voice input failed."),
      });
    });
  }, [
    handleVoiceListeningResult,
    isListening,
    isShortcutVoiceMode,
    isStreaming,
    clearShortcutBubble,
    resetThinkingState,
    showShortcutBubble,
    voiceController,
  ]);

  const handleVoiceStop = useCallback(() => {
    if (!voiceController || !isListeningRef.current) return;

    isListeningRef.current = false;

    void voiceController.stopListening()
      .then((transcript) => {
        handleVoiceListeningResult({ transcript });
      })
      .catch((error) => {
        handleVoiceListeningResult({
          transcript: null,
          error: error instanceof Error ? error : new Error("Voice input failed."),
        });
      });
  }, [handleVoiceListeningResult, voiceController]);

  const handleVoiceCancel = useCallback(() => {
    if (!voiceController || !isListeningRef.current) return;

    isListeningRef.current = false;
    shortcutRequestUrlRef.current = null;
    setIsListening(false);
    setVoiceError(null);

    if (isShortcutVoiceMode) {
      clearShortcutBubble();
      settleVoiceVisuals({ hideOverlay: false });
    } else {
      settleVoiceVisuals();
    }

    void voiceController.stopListening().catch(() => {});
  }, [
    clearShortcutBubble,
    isShortcutVoiceMode,
    settleVoiceVisuals,
    voiceController,
  ]);

  useEffect(() => {
    if (!isShortcutVoiceMode || !voiceController?.onListeningResult) return;

    return voiceController.onListeningResult((result) => {
      if (!isListeningRef.current) return;
      if (!result.error) return;
      handleVoiceListeningResult(result);
    });
  }, [handleVoiceListeningResult, isShortcutVoiceMode, voiceController]);

  useEffect(() => {
    if (isShortcutVoiceMode || !isListening) return;

    const stopListening = () => handleVoiceStop();
    window.addEventListener("mouseup", stopListening);
    window.addEventListener("blur", stopListening);

    return () => {
      window.removeEventListener("mouseup", stopListening);
      window.removeEventListener("blur", stopListening);
    };
  }, [handleVoiceStop, isListening, isShortcutVoiceMode]);

  useEffect(() => {
    if (!isShortcutVoiceMode || !voiceController) return;

    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (event.altKey && event.code === "KeyZ") {
        event.preventDefault();
        if (event.shiftKey) {
          shortcutThreadController.clearThread();
        }
        handleVoiceStart();
      }
    };

    const handleWindowKeyUp = (event: KeyboardEvent) => {
      if (!isListening) return;
      if (event.code === "KeyZ" || event.key === "Alt") {
        event.preventDefault();
        handleVoiceStop();
      }
    };

    const handleWindowBlur = () => {
      if (isListening) {
        handleVoiceCancel();
      }
    };

    window.addEventListener("keydown", handleWindowKeyDown);
    window.addEventListener("keyup", handleWindowKeyUp);
    window.addEventListener("blur", handleWindowBlur);

    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown);
      window.removeEventListener("keyup", handleWindowKeyUp);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [
    handleVoiceCancel,
    handleVoiceStart,
    handleVoiceStop,
    isListening,
    isShortcutVoiceMode,
    voiceController,
  ]);

  useEffect(() => {
    if (!isShortcutVoiceMode) return;

    let previousUrl = window.location.href;
    const handleUrlChange = () => {
      const nextUrl = window.location.href;
      if (nextUrl === previousUrl) return;

      previousUrl = nextUrl;
      shortcutRequestUrlRef.current = null;
      isListeningRef.current = false;
      streamingTextRef.current = "";
      resetThinkingState();
      setIsListening(false);
      setIsStreaming(false);
      setVoiceError(null);
      clearShortcutBubble({ hideOverlay: false });
      settleVoiceVisuals();
    };

    const intervalId = window.setInterval(handleUrlChange, 250);
    window.addEventListener("popstate", handleUrlChange);
    window.addEventListener("hashchange", handleUrlChange);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("popstate", handleUrlChange);
      window.removeEventListener("hashchange", handleUrlChange);
    };
  }, [clearShortcutBubble, isShortcutVoiceMode, resetThinkingState, settleVoiceVisuals]);

  if (isShortcutVoiceMode) {
    return null;
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: height || "100%",
        fontFamily: COLORS.sans,
        color: COLORS.text,
        fontSize: 13,
      }}
    >
      {/* Message list */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "12px 14px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        {messages.length === 0 && (
          <div
            style={{
              color: COLORS.muted,
              fontSize: 12,
              textAlign: "center",
              padding: "40px 20px",
              lineHeight: 1.6,
            }}
          >
            {voiceController ? (
              <>
                Type a message or hold the mic button
                <br />
                for voice mode
              </>
            ) : (
              <>
                Type a message or use push-to-talk
                <br />
                (Ctrl+Alt+Space)
              </>
            )}
          </div>
        )}

        {messages.map((msg) => (
          <MessageBubble key={msg.id} message={msg} />
        ))}

        <div ref={messagesEndRef} />
      </div>

      {/* Input bar */}
      <div
        style={{
          padding: "8px 12px 12px",
          borderTop: `1px solid ${COLORS.border}`,
        }}
      >
        {voiceError && (
          <div
            role="alert"
            style={{
              marginBottom: 8,
              padding: "8px 10px",
              borderRadius: 10,
              border: "1px solid rgba(248, 113, 113, 0.28)",
              background: "rgba(127, 29, 29, 0.35)",
              color: "#fca5a5",
              fontSize: 12,
              lineHeight: 1.5,
            }}
          >
            {voiceError}
          </div>
        )}
        <div
          style={{
            display: "flex",
            gap: 8,
            alignItems: "flex-end",
            background: COLORS.assistantBubble,
            borderRadius: 12,
            padding: "8px 12px",
            border: `1px solid ${COLORS.border}`,
          }}
        >
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask CursorBuddy..."
            aria-label="Type a message"
            disabled={isStreaming}
            rows={1}
            style={{
              flex: 1,
              background: "transparent",
              border: "none",
              outline: "none",
              color: COLORS.text,
              fontFamily: COLORS.sans,
              fontSize: 13,
              lineHeight: 1.5,
              resize: "none",
              minHeight: 20,
              maxHeight: 120,
            }}
          />
          {voiceController && (
            <button
              type="button"
              onMouseDown={handleVoiceStart}
              aria-label="Hold to talk"
              disabled={isStreaming}
              style={{
                width: 32,
                height: 32,
                borderRadius: "50%",
                border: "none",
                background: isListening ? "#2563eb" : COLORS.assistantBubble,
                color: "#fff",
                cursor: isStreaming ? "default" : "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 12,
                fontWeight: 700,
                lineHeight: 1,
                flexShrink: 0,
              }}
            >
              Mic
            </button>
          )}
          <button
            onClick={() => sendMessage(input)}
            disabled={isStreaming || !input.trim()}
            aria-label="Send message"
            style={{
              width: 32,
              height: 32,
              borderRadius: "50%",
              border: "none",
              background:
                isStreaming || !input.trim()
                  ? COLORS.muted
                  : COLORS.blue,
              color: "#fff",
              cursor:
                isStreaming || !input.trim()
                  ? "default"
                  : "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 16,
              fontWeight: 700,
              lineHeight: 1,
              flexShrink: 0,
              transition: "background 0.15s",
            }}
          >
            ↑
          </button>
        </div>
      </div>
    </div>
  );
};

// ── Message Bubble ────────────────────────────────────────

const MessageBubble: React.FC<{ message: ChatMessage }> = ({ message }) => {
  const isUser = message.role === "user";
  const isSystem = message.role === "system";

  return (
    <div
      style={{
        display: "flex",
        justifyContent: isUser ? "flex-end" : "flex-start",
        width: "100%",
      }}
    >
      <div
        style={{
          maxWidth: "85%",
          padding: "8px 12px",
          borderRadius: isUser ? "12px 12px 4px 12px" : "12px 12px 12px 4px",
          background: isSystem
            ? "rgba(239, 68, 68, 0.1)"
            : isUser
            ? COLORS.userBubble
            : COLORS.assistantBubble,
          border: isSystem
            ? "1px solid rgba(239, 68, 68, 0.2)"
            : `1px solid ${COLORS.border}`,
          fontSize: 13,
          lineHeight: 1.55,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          color: isSystem ? "#fca5a5" : COLORS.text,
        }}
      >
        {!isUser &&
          !isSystem &&
          (message.isThinking || (message.thinkingDurationMs ?? 0) > 0) && (
            <ThinkingChip
              active={Boolean(message.isThinking)}
              durationMs={message.thinkingDurationMs ?? 0}
            />
          )}

        {/* Render content with basic code block support */}
        <MessageContent content={message.content} />

        {message.isStreaming && (
          <span
            style={{
              display: "inline-block",
              width: 6,
              height: 14,
              background: COLORS.blue,
              borderRadius: 1,
              marginLeft: 2,
              animation: "cursor-buddy-blink 1s infinite",
              verticalAlign: "text-bottom",
            }}
          />
        )}
      </div>
    </div>
  );
};

// ── Thinking Chip ─────────────────────────────────────────

const ThinkingChip: React.FC<{ active: boolean; durationMs: number }> = ({
  active,
  durationMs,
}) => {
  const label = active
    ? "Thinking"
    : `Thought for ${formatThinkingDuration(durationMs)}`;

  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        width: "fit-content",
        maxWidth: "100%",
        marginBottom: 8,
        padding: "4px 10px",
        borderRadius: 999,
        border: "1px solid rgba(59, 130, 246, 0.18)",
        background: "rgba(59, 130, 246, 0.08)",
        color: "#93c5fd",
        fontSize: 11,
        fontWeight: 500,
        lineHeight: 1,
        letterSpacing: 0.2,
        animation: active ? "cursor-buddy-thinking-pulse 1.8s ease infinite" : undefined,
      }}
    >
      <span style={{ fontSize: 10, opacity: 0.9 }}>✦</span>
      <span>{label}</span>
    </div>
  );
};

// ── Message Content (basic markdown) ──────────────────────

const MessageContent: React.FC<{ content: string }> = ({ content }) => {
  if (!content) return null;

  // Split by code blocks
  const parts = content.split(/(```[\s\S]*?```)/g);

  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith("```") && part.endsWith("```")) {
          const lines = part.slice(3, -3).split("\n");
          const lang = lines[0]?.trim() || "";
          const code = (lang ? lines.slice(1) : lines).join("\n").trim();
          return (
            <pre
              key={i}
              style={{
                background: "rgba(0,0,0,0.3)",
                borderRadius: 6,
                padding: "8px 10px",
                margin: "6px 0",
                fontSize: 11,
                fontFamily: COLORS.mono,
                lineHeight: 1.45,
                overflowX: "auto",
                border: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              {lang && (
                <div
                  style={{
                    fontSize: 9,
                    color: COLORS.dim,
                    marginBottom: 4,
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                  }}
                >
                  {lang}
                </div>
              )}
              <code>{code}</code>
            </pre>
          );
        }

        // Inline code
        return (
          <span key={i}>
            {part.split(/(`[^`]+`)/g).map((seg, j) => {
              if (seg.startsWith("`") && seg.endsWith("`")) {
                return (
                  <code
                    key={j}
                    style={{
                      background: "rgba(255,255,255,0.06)",
                      padding: "1px 5px",
                      borderRadius: 3,
                      fontSize: 12,
                      fontFamily: COLORS.mono,
                    }}
                  >
                    {seg.slice(1, -1)}
                  </code>
                );
              }
              // Bold
              return (
                <span key={j}>
                  {seg.split(/(\*\*[^*]+\*\*)/g).map((s, k) => {
                    if (s.startsWith("**") && s.endsWith("**")) {
                      return <strong key={k}>{s.slice(2, -2)}</strong>;
                    }
                    return s;
                  })}
                </span>
              );
            })}
          </span>
        );
      })}

    </>
  );
};

// ── Audio Playback Helper ─────────────────────────────────

function formatThinkingDuration(durationMs: number): string {
  const seconds = Math.max(durationMs, 100) / 1000;
  return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`;
}

function playAudioBase64(base64: string, mimeType: string): void {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.onended = () => URL.revokeObjectURL(url);
    audio.play().catch((err) => console.warn("[ChatPanel] audio.play() failed:", err));
  } catch (err) {
    console.warn("[ChatPanel] playAudioBase64 error:", err);
  }
}
