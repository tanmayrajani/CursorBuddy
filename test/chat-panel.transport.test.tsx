import React from "react";
import { afterEach, describe, expect, it } from "vitest";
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

afterEach(() => {
  cleanup();
  eventBus.removeAllListeners();
});

describe("ChatPanel transport integration", () => {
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
