import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatPanel } from "../src/components/ChatPanel";
import { eventBus } from "../src/events/event-bus";
import type {
  ChatTransport,
  InferenceChunk,
  RunInferenceParams,
  SpeakResult,
  TranscriptData,
} from "../src/lib/chat-transport";
import type {
  VoiceController,
  VoiceListeningResult,
} from "../src/lib/voice-controller";

class FakeChatTransport implements ChatTransport {
  private inferenceListeners = new Set<(chunk: InferenceChunk) => void>();
  private transcriptListeners = new Set<(data: TranscriptData) => void>();
  readonly requests: RunInferenceParams[] = [];
  readonly spoken: string[] = [];

  onInferenceChunk(callback: (chunk: InferenceChunk) => void) {
    this.inferenceListeners.add(callback);
    return () => this.inferenceListeners.delete(callback);
  }

  onTranscript(callback: (data: TranscriptData) => void) {
    this.transcriptListeners.add(callback);
    return () => this.transcriptListeners.delete(callback);
  }

  runInference(params: RunInferenceParams) {
    this.requests.push(params);
  }

  async speak(text: string): Promise<SpeakResult | null> {
    this.spoken.push(text);
    return null;
  }

  emitInference(chunk: InferenceChunk) {
    this.inferenceListeners.forEach((listener) => listener(chunk));
  }
}

class FakeVoiceController implements VoiceController {
  readonly startCalls = { count: 0 };
  readonly stopCalls = { count: 0 };
  stopResult: string | null = null;
  readonly spoken: string[] = [];
  startError: Error | null = null;
  private resultListeners = new Set<(result: VoiceListeningResult) => void>();

  async startListening(): Promise<void> {
    this.startCalls.count += 1;
    if (this.startError) {
      throw this.startError;
    }
  }

  async stopListening(): Promise<string | null> {
    this.stopCalls.count += 1;
    return this.stopResult;
  }

  async speak(text: string): Promise<void> {
    this.spoken.push(text);
  }

  onListeningResult(callback: (result: VoiceListeningResult) => void) {
    this.resultListeners.add(callback);
    return () => this.resultListeners.delete(callback);
  }

  emitResult(result: VoiceListeningResult) {
    this.resultListeners.forEach((listener) => listener(result));
  }
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  eventBus.removeAllListeners();
});

describe("ChatPanel transport integration", () => {
  it("hides chat controls in keyboard shortcut mode", () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();

    render(
      <ChatPanel
        transport={transport}
        voiceController={voiceController}
        mode="shortcut-voice"
      />
    );

    expect(screen.queryByLabelText("Type a message")).toBeNull();
    expect(screen.queryByLabelText("Send message")).toBeNull();
    expect(screen.queryByLabelText("Toggle voice mode")).toBeNull();
  });

  it("starts and stops listening from the Option+Z shortcut", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    const states: string[] = [];
    const bubbleTexts: string[] = [];
    voiceController.stopResult = "take me to settings";

    eventBus.on("cursor:set-voice-state", ({ state }) => {
      states.push(state);
    });
    eventBus.on("cursor:set-bubble-text", ({ text }) => {
      bubbleTexts.push(text);
    });

    render(
      <ChatPanel
        transport={transport}
        voiceController={voiceController}
        mode="shortcut-voice"
      />
    );

    fireEvent.keyDown(window, { altKey: true, code: "KeyZ", key: "z" });
    fireEvent.keyUp(window, { code: "KeyZ", key: "z" });

    await waitFor(() => {
      expect(voiceController.startCalls.count).toBe(1);
      expect(voiceController.stopCalls.count).toBe(1);
      expect(transport.requests).toEqual([
        { transcript: "take me to settings", voiceMode: true },
      ]);
      expect(states).toContain("listening");
      expect(states).toContain("processing");
      expect(bubbleTexts).toContain("Listening...");
      expect(bubbleTexts).toContain("Thinking...");
    });
  });

  it("waits for shortcut release before sending a captured transcript", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    voiceController.stopResult = "open settings";

    render(
      <ChatPanel
        transport={transport}
        voiceController={voiceController}
        mode="shortcut-voice"
      />
    );

    fireEvent.keyDown(window, { altKey: true, code: "KeyZ", key: "z" });
    voiceController.emitResult({ transcript: "open settings" });

    await Promise.resolve();
    expect(transport.requests).toEqual([]);

    fireEvent.keyUp(window, { code: "KeyZ", key: "z" });

    await waitFor(() => {
      expect(transport.requests).toEqual([
        { transcript: "open settings", voiceMode: true },
      ]);
    });
  });

  it("cancels shortcut capture when the window blurs", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    voiceController.stopResult = "open settings";

    render(
      <ChatPanel
        transport={transport}
        voiceController={voiceController}
        mode="shortcut-voice"
      />
    );

    fireEvent.keyDown(window, { altKey: true, code: "KeyZ", key: "z" });
    fireEvent.blur(window);

    await waitFor(() => {
      expect(voiceController.stopCalls.count).toBe(1);
    });

    expect(transport.requests).toEqual([]);

    fireEvent.keyUp(window, { code: "KeyZ", key: "z" });
    await Promise.resolve();
    expect(voiceController.stopCalls.count).toBe(1);
    expect(transport.requests).toEqual([]);
  });

  it("shows a cursor bubble when shortcut voice captures no transcript", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    const bubbleTexts: string[] = [];
    const hideEvents: number[] = [];

    eventBus.on("cursor:set-bubble-text", ({ text }) => {
      bubbleTexts.push(text);
    });
    eventBus.on("cursor:hide", () => {
      hideEvents.push(Date.now());
    });

    render(
      <ChatPanel
        transport={transport}
        voiceController={voiceController}
        mode="shortcut-voice"
      />
    );

    fireEvent.keyDown(window, { altKey: true, code: "KeyZ", key: "z" });
    fireEvent.keyUp(window, { code: "KeyZ", key: "z" });

    await waitFor(() => {
      expect(bubbleTexts).toContain("I didn't catch that.");
      expect(transport.requests).toEqual([]);
      expect(hideEvents).toHaveLength(0);
    });
  });

  it("shows shortcut voice replies near the cursor and hides them after 5 seconds", async () => {
    vi.useFakeTimers();

    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    const bubbleTexts: string[] = [];
    const hideEvents: number[] = [];
    voiceController.stopResult = "help me";

    eventBus.on("cursor:set-bubble-text", ({ text }) => {
      bubbleTexts.push(text);
    });
    eventBus.on("cursor:hide", () => {
      hideEvents.push(Date.now());
    });

    render(
      <ChatPanel
        transport={transport}
        voiceController={voiceController}
        mode="shortcut-voice"
      />
    );

    fireEvent.keyDown(window, { altKey: true, code: "KeyZ", key: "z" });
    fireEvent.keyUp(window, { code: "KeyZ", key: "z" });

    await Promise.resolve();
    await Promise.resolve();
    expect(transport.requests).toEqual([{ transcript: "help me", voiceMode: true }]);

    transport.emitInference({ type: "text", text: "Right here" });
    transport.emitInference({ type: "done" });

    await Promise.resolve();
    await Promise.resolve();
    expect(voiceController.spoken).toEqual(["Right here"]);
    expect(bubbleTexts).toContain("Right here");

    vi.advanceTimersByTime(4999);
    expect(hideEvents).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(bubbleTexts[bubbleTexts.length - 1]).toBe("");
    expect(hideEvents).toHaveLength(1);
  });

  it("dismisses the shortcut response bubble when the URL changes", async () => {
    vi.useFakeTimers();

    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    const bubbleTexts: string[] = [];
    const hideEvents: number[] = [];
    voiceController.stopResult = "help me";

    eventBus.on("cursor:set-bubble-text", ({ text }) => {
      bubbleTexts.push(text);
    });
    eventBus.on("cursor:hide", () => {
      hideEvents.push(Date.now());
    });

    render(
      <ChatPanel
        transport={transport}
        voiceController={voiceController}
        mode="shortcut-voice"
      />
    );

    fireEvent.keyDown(window, { altKey: true, code: "KeyZ", key: "z" });
    fireEvent.keyUp(window, { code: "KeyZ", key: "z" });

    await Promise.resolve();
    await Promise.resolve();
    expect(transport.requests).toEqual([{ transcript: "help me", voiceMode: true }]);

    transport.emitInference({ type: "text", text: "Right here" });
    transport.emitInference({ type: "done" });

    await Promise.resolve();
    await Promise.resolve();
    expect(bubbleTexts).toContain("Right here");

    window.history.pushState({}, "", "/settings");
    vi.advanceTimersByTime(250);

    expect(bubbleTexts[bubbleTexts.length - 1]).toBe("");
    expect(hideEvents).toHaveLength(1);
  });

  it("starts listening when the hold-to-talk button is pressed", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    const states: string[] = [];

    eventBus.on("cursor:set-voice-state", ({ state }) => {
      states.push(state);
    });

    render(<ChatPanel transport={transport} voiceController={voiceController} />);

    fireEvent.mouseDown(screen.getByLabelText("Hold to talk"));

    await waitFor(() => {
      expect(voiceController.startCalls.count).toBe(1);
      expect(states).toContain("listening");
    });
  });

  it("sends the final transcript when the hold-to-talk button is released", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    const states: string[] = [];
    voiceController.stopResult = "show me the save button";

    eventBus.on("cursor:set-voice-state", ({ state }) => {
      states.push(state);
    });

    render(<ChatPanel transport={transport} voiceController={voiceController} />);

    const voiceButton = screen.getByLabelText("Hold to talk");
    fireEvent.mouseDown(voiceButton);
    fireEvent.mouseUp(voiceButton);

    await waitFor(() => {
      expect(voiceController.stopCalls.count).toBe(1);
      expect(transport.requests).toEqual([
        { transcript: "show me the save button", voiceMode: true },
      ]);
      expect(states).toContain("processing");
    });
  });

  it("speaks voice-triggered replies and returns the buddy to idle", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    const states: string[] = [];
    voiceController.stopResult = "help me";

    eventBus.on("cursor:set-voice-state", ({ state }) => {
      states.push(state);
    });

    render(<ChatPanel transport={transport} voiceController={voiceController} />);

    const voiceButton = screen.getByLabelText("Hold to talk");
    fireEvent.mouseDown(voiceButton);
    fireEvent.mouseUp(voiceButton);

    await waitFor(() => {
      expect(transport.requests).toEqual([{ transcript: "help me", voiceMode: true }]);
    });

    transport.emitInference({ type: "text", text: "Right here" });
    transport.emitInference({ type: "done" });

    await waitFor(() => {
      expect(voiceController.spoken).toEqual(["Right here"]);
      expect(states).toContain("responding");
      expect(states[states.length - 1]).toBe("idle");
    });
  });

  it("shows an inline voice error and keeps typed chat available", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();
    voiceController.startError = new Error("Microphone access was denied.");

    render(<ChatPanel transport={transport} voiceController={voiceController} />);

    fireEvent.mouseDown(screen.getByLabelText("Hold to talk"));

    expect(await screen.findByText("Microphone access was denied.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Type a message"), {
      target: { value: "fallback still works" },
    });
    fireEvent.click(screen.getByLabelText("Send message"));

    expect(transport.requests).toEqual([{ transcript: "fallback still works" }]);
  });

  it("shows a retry message when no voice transcript is captured", async () => {
    const transport = new FakeChatTransport();
    const voiceController = new FakeVoiceController();

    render(<ChatPanel transport={transport} voiceController={voiceController} />);

    const voiceButton = screen.getByLabelText("Hold to talk");
    fireEvent.mouseDown(voiceButton);
    fireEvent.mouseUp(voiceButton);

    expect(await screen.findByText("I didn't catch that. Try again.")).toBeTruthy();
    expect(transport.requests).toEqual([]);
  });

  it("streams assistant text through an injected transport", async () => {
    const transport = new FakeChatTransport();

    render(<ChatPanel transport={transport} />);

    fireEvent.change(screen.getByLabelText("Type a message"), {
      target: { value: "hello buddy" },
    });
    fireEvent.click(screen.getByLabelText("Send message"));

    expect(transport.requests).toEqual([{ transcript: "hello buddy" }]);

    transport.emitInference({ type: "text", text: "hey there" });
    transport.emitInference({ type: "done" });

    expect(await screen.findByText("hello buddy")).toBeTruthy();
    expect(await screen.findByText("hey there")).toBeTruthy();
    expect(transport.spoken).toEqual(["hey there"]);
  });

  it("emits cursor flight when the assistant returns a point tag", async () => {
    const transport = new FakeChatTransport();
    let flyPayload:
      | { x: number; y: number; label: string; bubbleText?: string }
      | null = null;

    eventBus.on("cursor:fly-to", (payload) => {
      flyPayload = payload;
    });

    render(<ChatPanel transport={transport} />);

    fireEvent.change(screen.getByLabelText("Type a message"), {
      target: { value: "where is it?" },
    });
    fireEvent.click(screen.getByLabelText("Send message"));

    transport.emitInference({
      type: "text",
      text: "look here [POINT:12,34:button]",
    });
    transport.emitInference({ type: "done" });

    await waitFor(() => {
      expect(flyPayload).toEqual({
        x: 12,
        y: 34,
        label: "button",
      });
    });

    expect(await screen.findByText("look here")).toBeTruthy();
  });
});
