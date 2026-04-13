import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { approveAll } from "@github/copilot-sdk";
import {
  getKnowledgeBaseMatches,
  type KnowledgeBaseMatch,
} from "./knowledge-base";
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

function compactActionLabels(labels: string[] | undefined): string[] {
  return (labels ?? []).filter((label) => {
    const normalized = label.trim().toLowerCase();
    return ![
      "recommended for:",
      "note:",
      "caution:",
      "warning:",
      "tip:",
    ].includes(normalized);
  });
}

function logKnowledgeBaseSelection(
  request: CopilotChatRequest,
  kbMatches: KnowledgeBaseMatch[]
) {
  console.info(
    `[cursorbuddy] kb_prompt session=${request.sessionId} version=1 count=${kbMatches.length} titles=${JSON.stringify(
      kbMatches.map((match) => match.article.title)
    )}`
  );
}

export function buildCursorBuddyPrompt(
  request: CopilotChatRequest,
  options: { kbMatches?: KnowledgeBaseMatch[] } = {}
): string {
  const domSnippets = request.context?.domSnippets ?? [];
  const screenshot = request.context?.screenshot;
  const kbMatches = options.kbMatches ?? [];

  const lines = [
    "you are cursorbuddy, a concise assistant embedded inside frontend2.",
    "answer in a short, helpful way.",
    "if pointing would help, append a point tag at the very end in the format [POINT:x,y:label] using integer viewport pixel coordinates.",
    "if visible elements already include x/y coordinates, use those exact coordinates.",
    "if DOM coordinates are unavailable and a screenshot is attached, infer integer x,y coordinates directly from the screenshot.",
    "use visible DOM elements and the screenshot for what is on the current screen right now.",
    "use the retrieved Airbase KB evidence below for product workflows, navigation paths, tabs, and labels that may not be visible on screen.",
    "if the KB evidence suggests multiple plausible flows, ask exactly one concise clarifying question before giving steps.",
    "do not invent exact tabs, paths, or labels unless they are supported by visible context or KB evidence.",
    "if pointing would not help, append [POINT:none].",
    "kb_prompt_version: 1",
    `kb_match_count: ${kbMatches.length}`,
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

  if (screenshot) {
    lines.push("- screenshot attached: yes");
    if (screenshot.width && screenshot.height) {
      lines.push(`- screenshot viewport: ${screenshot.width}x${screenshot.height} pixels`);
      lines.push(
        "  top-left of the screenshot is (0,0); use screenshot coordinates relative to that viewport."
      );
    }
    lines.push(
      domSnippets.length > 0
        ? "  use the screenshot alongside the DOM snippets when labels, icons, or layout details are relevant."
        : "  DOM snippets are disabled for this request, so rely on the screenshot for locating visible CTAs, links, icons, and layout."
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

  if (kbMatches.length > 0) {
    lines.push("- retrieved Airbase KB evidence:");
    kbMatches.forEach((match, index) => {
      lines.push(
        `${index + 1}. article="${match.article.title}" module="${match.article.module ?? "unknown"}" breadcrumbs="${(match.article.breadcrumbs ?? []).join(" > ")}"`
      );

      if (match.matchedTerms.length > 0) {
        lines.push(`   matched terms: ${match.matchedTerms.join(", ")}`);
      }

      if (match.article.summary) {
        lines.push(`   summary: ${match.article.summary}`);
      }

      if (match.article.ui_paths && match.article.ui_paths.length > 0) {
        lines.push(`   likely paths: ${match.article.ui_paths.slice(0, 3).join(" | ")}`);
      }

      const sections = match.relevantSections.length > 0
        ? match.relevantSections
        : (match.article.sections ?? []).slice(0, 1);

      sections.slice(0, 2).forEach((section) => {
        const parentPath =
          section.parents && section.parents.length > 0
            ? ` (${section.parents.join(" > ")})`
            : "";
        lines.push(`   section: ${section.heading ?? "unknown"}${parentPath}`);

        const clues = section.navigation_clues ?? [];
        clues.slice(0, 2).forEach((clue) => {
          lines.push(`   clue: ${clue}`);
        });
      });

      const actionLabels = compactActionLabels(match.article.action_labels);
      if (actionLabels.length > 0) {
        lines.push(`   actions: ${actionLabels.slice(0, 8).join(", ")}`);
      }

      lines.push(`   source: ${match.article.url}`);
    });
  } else {
    lines.push("- retrieved Airbase KB evidence: none");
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

      const kbMatches = getKnowledgeBaseMatches(request);
      logKnowledgeBaseSelection(request, kbMatches);
      const prompt = buildCursorBuddyPrompt(request, {
        kbMatches,
      });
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
