import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import {
  createHttpChatTransport,
  type ChatTransportContext,
  type InferenceChunk,
} from "../src/lib/chat-transport";

function createNdjsonResponse(lines: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
    },
  });
}

describe("HTTP chat transport", () => {
  it("posts transcript and context, then emits streamed chunks", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const chunks: InferenceChunk[] = [];
    const context: ChatTransportContext = {
      route: "/workflows/123",
      domSnippets: [{ text: "Save", x: 111, y: 222 }],
      screenshot: {
        data: "ZmFrZS1pbWFnZQ==",
        mimeType: "image/png",
        width: 1280,
        height: 720,
      },
    };

    const transport = createHttpChatTransport({
      endpoint: "http://localhost:4310/api/chat",
      sessionId: "session-demo",
      getContext: async () => context,
      fetchImpl: async (input, init) => {
        requests.push({
          url: String(input),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return createNdjsonResponse([
          { type: "text", text: "right here [POINT:111,222:save]" },
          { type: "done" },
        ]);
      },
    });

    transport.onInferenceChunk((chunk) => {
      chunks.push(chunk);
    });

    transport.runInference({ transcript: "where do i save?" });

    await waitFor(() => {
      expect(chunks).toEqual([
        { type: "text", text: "right here [POINT:111,222:save]" },
        { type: "done" },
      ]);
    });

    expect(requests).toEqual([
      {
        url: "http://localhost:4310/api/chat",
        body: {
          sessionId: "session-demo",
          transcript: "where do i save?",
          context,
          voice: { input: "text" },
        },
      },
    ]);
  });

  it("emits an error chunk when the backend request fails", async () => {
    const chunks: InferenceChunk[] = [];

    const transport = createHttpChatTransport({
      endpoint: "http://localhost:4310/api/chat",
      fetchImpl: async () =>
        new Response("backend unavailable", {
          status: 503,
        }),
    });

    transport.onInferenceChunk((chunk) => {
      chunks.push(chunk);
    });

    transport.runInference({ transcript: "hello" });

    await waitFor(() => {
      expect(chunks).toEqual([
        { type: "error", error: "backend unavailable" },
      ]);
    });
  });

  it("resolves a fresh session id for each request when sessionId is a function", async () => {
    const sessionIds: string[] = [];

    const transport = createHttpChatTransport({
      endpoint: "http://localhost:4310/api/chat",
      sessionId: () => `session-${sessionIds.length + 1}`,
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        sessionIds.push(String(body.sessionId));
        return createNdjsonResponse([{ type: "done" }]);
      },
    });

    transport.runInference({ transcript: "first" });
    transport.runInference({ transcript: "second" });

    await waitFor(() => {
      expect(sessionIds).toEqual(["session-1", "session-2"]);
    });
  });

  it("forwards explicit shortcut session metadata with the request and streamed chunks", async () => {
    const requests: Array<unknown> = [];
    const chunks: InferenceChunk[] = [];

    const transport = createHttpChatTransport({
      endpoint: "http://localhost:4310/api/chat",
      fetchImpl: async (_input, init) => {
        requests.push(JSON.parse(String(init?.body ?? "{}")));
        return createNdjsonResponse([
          { type: "text", text: "follow-up answer" },
          { type: "done" },
        ]);
      },
    });

    transport.onInferenceChunk((chunk) => {
      chunks.push(chunk);
    });

    transport.runInference({
      transcript: "follow up",
      voiceMode: true,
      sessionId: "shortcut-session-1",
      requestId: "request-42",
      deliveryMode: "immediate",
    });

    await waitFor(() => {
      expect(chunks).toEqual([
        { type: "text", text: "follow-up answer", requestId: "request-42" },
        { type: "done", requestId: "request-42" },
      ]);
    });

    expect(requests).toEqual([
      {
        sessionId: "shortcut-session-1",
        transcript: "follow up",
        requestId: "request-42",
        mode: "immediate",
        voice: { input: "microphone" },
      },
    ]);
  });
});
