import { approveAll } from "@github/copilot-sdk";
import type { CopilotRuntime } from "./service";
import type { CopilotChatRequest } from "./protocol";

type AssistantMessage = {
  data?: {
    content?: string;
  };
};

export interface CopilotSessionLike {
  sendAndWait(options: { prompt: string }): Promise<AssistantMessage | undefined>;
}

export interface CopilotClientLike {
  createSession(options: {
    sessionId: string;
    model: string;
    onPermissionRequest: typeof approveAll;
  }): Promise<CopilotSessionLike>;
}

export interface SdkCopilotRuntimeOptions {
  client: CopilotClientLike;
  model?: string;
}

export function buildCursorBuddyPrompt(request: CopilotChatRequest): string {
  const domSnippets = request.context?.domSnippets ?? [];

  const lines = [
    "you are cursorbuddy, a concise assistant embedded inside frontend2.",
    "answer in a short, helpful way.",
    "if one of the provided visible elements is the best place to guide the user, append a point tag at the very end using the exact provided coordinates in the format [POINT:x,y:label].",
    "if pointing would not help, append [POINT:none].",
    "",
    "current app context:",
    `- route: ${request.context?.route ?? "unknown"}`,
    `- workflow: ${request.context?.workflow ?? "unknown"}`,
  ];

  if (request.context?.selectedText) {
    lines.push(`- selected text: ${request.context.selectedText}`);
  }

  if (request.context?.appState) {
    lines.push("- app state:");
    lines.push(JSON.stringify(request.context.appState, null, 2));
  }

  if (domSnippets.length > 0) {
    lines.push("- visible elements:");
    domSnippets.forEach((snippet, index) => {
      lines.push(
        `${index + 1}. text="${snippet.text}" selector="${snippet.selector ?? ""}" x=${snippet.x ?? "unknown"} y=${snippet.y ?? "unknown"}`
      );
    });
  }

  lines.push("", `user request: ${request.transcript}`);
  return lines.join("\n");
}

export function createSdkCopilotRuntime(
  options: SdkCopilotRuntimeOptions
): CopilotRuntime {
  const sessions = new Map<string, CopilotSessionLike>();
  const model = options.model ?? "gpt-4.1";

  return {
    async *respond(request) {
      let session = sessions.get(request.sessionId);

      if (!session) {
        session = await options.client.createSession({
          sessionId: request.sessionId,
          model,
          onPermissionRequest: approveAll,
        });
        sessions.set(request.sessionId, session);
      }

      const prompt = buildCursorBuddyPrompt(request);
      const response = await session.sendAndWait({ prompt });
      yield { type: "text", text: response?.data?.content ?? "" };
      yield { type: "done" };
    },
  };
}
