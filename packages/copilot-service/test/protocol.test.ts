import { describe, expect, it } from "vitest";
import {
  parseCopilotChatRequest,
  parseCopilotServerEvent,
} from "../src/protocol";

describe("Copilot service protocol", () => {
  it("accepts frontend context that CursorBuddy needs for web chat", () => {
    const request = parseCopilotChatRequest({
      sessionId: "session-123",
      transcript: "how do i save this workflow?",
      context: {
        route: "/workflows/123/edit",
        workflow: "workflow-editor",
        appState: {
          stepId: "approval-step",
          dirty: true,
        },
        domSnippets: [
          {
            text: "Save changes",
            selector: "[data-testid='save-button']",
          },
        ],
        screenshot: {
          data: "ZmFrZS1pbWFnZQ==",
          mimeType: "image/png",
          width: 1280,
          height: 720,
        },
      },
      voice: {
        input: "microphone",
      },
    });

    expect(request.context?.route).toBe("/workflows/123/edit");
    expect(request.context?.appState).toEqual({
      stepId: "approval-step",
      dirty: true,
    });
    expect(request.context?.domSnippets?.[0]?.selector).toBe(
      "[data-testid='save-button']"
    );
    expect(request.context?.screenshot?.mimeType).toBe("image/png");
    expect(request.voice?.input).toBe("microphone");
  });

  it("accepts the server event shapes the web transport needs", () => {
    expect(
      parseCopilotServerEvent({
        type: "text",
        text: "you can save from the top right",
      })
    ).toEqual({
      type: "text",
      text: "you can save from the top right",
    });

    expect(
      parseCopilotServerEvent({
        type: "voice_audio",
        audioBase64: "ZmFrZQ==",
        mimeType: "audio/mpeg",
      })
    ).toEqual({
      type: "voice_audio",
      audioBase64: "ZmFrZQ==",
      mimeType: "audio/mpeg",
    });
  });
});
