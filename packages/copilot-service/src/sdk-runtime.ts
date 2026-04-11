import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { approveAll } from "@github/copilot-sdk";
import type { CopilotRuntime } from "./service";
import type { CopilotChatRequest } from "./protocol";

type AssistantMessage = {
  data?: {
    content?: string;
  };
};

export interface CopilotSessionLike {
  sendAndWait(options: {
    prompt: string;
    attachments?: CopilotAttachment[];
  }): Promise<AssistantMessage | undefined>;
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

export const DEFAULT_COPILOT_MODEL = "gpt-5.4-mini";

export type CopilotAttachment =
  | {
      type: "file";
      path: string;
      displayName?: string;
    };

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

  if (request.context?.screenshot) {
    lines.push("- screenshot attached: yes");
    lines.push(
      "  use the screenshot alongside the DOM snippets when labels, icons, or layout details are relevant."
    );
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
  const model = options.model ?? DEFAULT_COPILOT_MODEL;

  async function createSession(sessionId: string): Promise<CopilotSessionLike> {
    const session = await options.client.createSession({
      sessionId,
      model,
      onPermissionRequest: approveAll,
    });
    sessions.set(sessionId, session);
    return session;
  }

  return {
    async *respond(request) {
      let session = sessions.get(request.sessionId);

      if (!session) {
        session = await createSession(request.sessionId);
      }

      const prompt = buildCursorBuddyPrompt(request);
      const screenshotAttachment = await createScreenshotAttachment(request);
      const attachments = screenshotAttachment
        ? [screenshotAttachment.attachment]
        : undefined;
      let response: AssistantMessage | undefined;

      try {
        response = await session.sendAndWait({ prompt, attachments });
      } catch (error) {
        if (!isMissingSessionError(error)) {
          throw error;
        }

        session = await createSession(request.sessionId);
        response = await session.sendAndWait({ prompt, attachments });
      } finally {
        await screenshotAttachment?.cleanup();
      }

      yield { type: "text", text: response?.data?.content ?? "" };
      yield { type: "done" };
    },
  };
}

async function createScreenshotAttachment(request: CopilotChatRequest): Promise<{
  attachment: CopilotAttachment;
  cleanup: () => Promise<void>;
} | undefined> {
  const screenshot = request.context?.screenshot;
  if (!screenshot) return undefined;

  const extension = inferImageExtension(screenshot.mimeType);
  const filename = `cursorbuddy-${request.sessionId}-${crypto.randomUUID()}.${extension}`;
  const filePath = join(tmpdir(), filename);
  await writeFile(filePath, Buffer.from(screenshot.data, "base64"));

  return {
    attachment: {
      type: "file",
      path: filePath,
      displayName: "frontend2-viewport.png",
    },
    cleanup: async () => {
      await unlink(filePath).catch(() => undefined);
    },
  };
}

function inferImageExtension(mimeType: string): string {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    default:
      return "png";
  }
}

function isMissingSessionError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("Session not found")
  );
}
