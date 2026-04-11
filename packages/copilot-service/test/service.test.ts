import { describe, expect, it } from "vitest";
import { createCopilotChatService } from "../src/service";

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}

describe("Copilot chat service", () => {
  it("forwards a validated request to the runtime and yields validated events", async () => {
    const calls: unknown[] = [];
    const runtime = {
      async *respond(request: unknown) {
        calls.push(request);
        yield { type: "text", text: "hello from copilot" };
        yield { type: "done" };
      },
    };

    const service = createCopilotChatService(runtime);

    const events = await collect(
      service.run({
        sessionId: "session-456",
        transcript: "show me where to save",
        context: {
          route: "/workflows/456",
        },
      })
    );

    expect(calls).toEqual([
      {
        sessionId: "session-456",
        transcript: "show me where to save",
        context: {
          route: "/workflows/456",
        },
      },
    ]);
    expect(events).toEqual([
      { type: "text", text: "hello from copilot" },
      { type: "done" },
    ]);
  });

  it("fails fast if the runtime yields an invalid event shape", async () => {
    const runtime = {
      async *respond() {
        yield { type: "voice_audio", audioBase64: "", mimeType: "audio/mpeg" };
      },
    };

    const service = createCopilotChatService(runtime);

    await expect(
      collect(
        service.run({
          sessionId: "session-789",
          transcript: "say hi",
        })
      )
    ).rejects.toThrow();
  });
});
