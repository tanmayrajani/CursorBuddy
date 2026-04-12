/// <reference types="vite/client" />

interface ScreenBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Electron overlay preload bridge */
interface ElectronAPI {
  // Cursor
  onCursorPosition: (callback: (position: { x: number; y: number }) => void) => () => void;
  setWindowPosition: (x: number, y: number) => void;
  setFollowingCursor: (following: boolean) => void;

  // Overlay commands (from panel)
  onOverlayCommand: (callback: (command: string, payload: Record<string, unknown>) => void) => () => void;

  // Screen
  onScreenBounds: (callback: (bounds: ScreenBounds) => void) => () => void;
  getScreenBounds: () => Promise<ScreenBounds>;

  // Inference
  onInferenceChunk: (callback: (chunk: { type: string; text?: string; error?: string; requestId?: string }) => void) => () => void;
  runInference: (params: {
    transcript: string;
    provider?: string;
    model?: string;
    attachments?: string[];
    voiceMode?: boolean;
    sessionId?: string;
    requestId?: string;
    deliveryMode?: "enqueue" | "immediate";
  }) => void;

  // STT
  onTranscript: (callback: (data: { text: string; isFinal: boolean }) => void) => () => void;
  sendAudio: (pcm16ArrayBuffer: ArrayBuffer) => void;

  // Push-to-talk
  onPushToTalk: (callback: (action: string) => void) => () => void;
  stopPushToTalk: () => void;

  // TTS
  speak: (text: string) => Promise<{ ok: boolean; audioBase64?: string; mimeType?: string; error?: string }>;

  // Selection detection
  onSelectionDetected?: (callback: (data: { text: string; source: string; bounds?: { x: number; y: number; width: number; height: number } | null; app?: string | null }) => void) => (() => void) | void;
  onSelectionCleared?: (callback: () => void) => (() => void) | void;
  getSelectionSuggestions?: (text: string) => Promise<Array<{ action: string; label: string; prompt: string }>>;
  triggerSelection?: (text: string) => void;
  setSelectionEnabled?: (enabled: boolean) => void;
}

interface Window {
  electronAPI?: ElectronAPI;
}
