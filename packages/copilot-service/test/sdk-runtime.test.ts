import { describe, expect, it } from "vitest";
import {
  buildCursorBuddyPrompt,
  createSdkCopilotRuntime,
} from "../src/sdk-runtime";

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}

describe("SDK Copilot runtime", () => {
  it("builds a prompt with route and visible element coordinates", () => {
    const prompt = buildCursorBuddyPrompt({
      sessionId: "session-1",
      transcript: "where do i save?",
      context: {
        route: "/workflows/1/edit",
        appState: { dirty: true },
        domSnippets: [
          {
            text: "Save changes",
            selector: "[data-testid='save']",
            x: 320,
            y: 64,
          },
        ],
      },
    });

    expect(prompt).toContain("route: /workflows/1/edit");
    expect(prompt).toContain('text="Save changes"');
    expect(prompt).toContain("x=320 y=64");
    expect(prompt).toContain("kb_prompt_version: 1");
    expect(prompt).toContain("kb_match_count: 0");
    expect(prompt).toContain("- retrieved Airbase KB evidence: none");
    expect(prompt).toContain("user request: where do i save?");
    expect(prompt).toContain("[POINT:x,y:label]");
  });

  it("builds a screenshot-only prompt that explains viewport pixel coordinates", () => {
    const prompt = buildCursorBuddyPrompt({
      sessionId: "session-1",
      transcript: "where is the save button?",
      context: {
        route: "/workflows/1/edit",
        screenshot: {
          data: "ZmFrZS1pbWFnZQ==",
          mimeType: "image/png",
          width: 1280,
          height: 720,
        },
      },
    });

    expect(prompt).toContain("screenshot attached: yes");
    expect(prompt).toContain("screenshot viewport: 1280x720 pixels");
    expect(prompt).toContain("top-left of the screenshot is (0,0)");
    expect(prompt).toContain("infer integer x,y coordinates directly from the screenshot");
    expect(prompt).toContain("kb_prompt_version: 1");
    expect(prompt).toContain("kb_match_count: 0");
    expect(prompt).not.toContain("- visible elements:");
  });

  it("includes compact KB evidence instead of requiring the full KB JSON in the prompt", () => {
    const prompt = buildCursorBuddyPrompt(
      {
        sessionId: "session-1",
        transcript: "where can i find archived receipts?",
        context: {
          route: "/expenses/receipt-inbox",
        },
      },
      {
        kbMatches: [
          {
            score: 42,
            matchedTerms: ["archived receipts", "receipt inbox"],
            article: {
              url: "https://example.com/article",
              title: "Manage Reimbursement Receipts Using Receipt Inbox",
              module: "Airbase by Paylocity Expense",
              breadcrumbs: [
                "Home",
                "Airbase by Paylocity Expense",
                "Manage Reimbursement Receipts Using Receipt Inbox",
              ],
              ui_paths: ["Receipt Inbox"],
              action_labels: ["Archived Receipts", "Restore", "Delete"],
              sections: [
                {
                  heading: "Archived Receipts",
                  parents: ["Manage Reimbursement Receipts Using Receipt Inbox"],
                  navigation_clues: [
                    "Archived Reimbursement receipts are listed under the Archived Receipts tab.",
                  ],
                },
              ],
            },
            relevantSections: [
              {
                heading: "Archived Receipts",
                parents: ["Manage Reimbursement Receipts Using Receipt Inbox"],
                navigation_clues: [
                  "Archived Reimbursement receipts are listed under the Archived Receipts tab.",
                  "Hover over the three dots on the receipt to restore, delete, or download the receipt.",
                ],
              },
            ],
          },
        ],
      }
    );

    expect(prompt).toContain("- retrieved Airbase KB evidence:");
    expect(prompt).toContain("kb_prompt_version: 1");
    expect(prompt).toContain("kb_match_count: 1");
    expect(prompt).toContain('article="Manage Reimbursement Receipts Using Receipt Inbox"');
    expect(prompt).toContain("matched terms: archived receipts, receipt inbox");
    expect(prompt).toContain("section: Archived Receipts");
    expect(prompt).toContain("Hover over the three dots on the receipt to restore, delete, or download the receipt.");
    expect(prompt).toContain("ask exactly one concise clarifying question");
  });

  it("creates a session and returns the assistant content as text plus done", async () => {
    const prompts: string[] = [];
    const attachmentsSeen: unknown[] = [];
    const createSessionCalls: Array<{ sessionId: string; model: string }> = [];

    const runtime = createSdkCopilotRuntime({
      client: {
        async createSession(options) {
          createSessionCalls.push({
            sessionId: options.sessionId,
            model: options.model,
          });

          return {
            async sendAndWait({ prompt, attachments }) {
              prompts.push(prompt);
              attachmentsSeen.push(attachments);
              return {
                data: {
                  content: "click save [POINT:320,64:save]",
                },
              };
            },
          };
        },
      },
      model: "gpt-5",
    });

    const events = await collect(
      runtime.respond({
        sessionId: "frontend2-demo",
        transcript: "where do i save?",
        context: {
          route: "/workflows/1/edit",
          screenshot: {
            data: "ZmFrZS1pbWFnZQ==",
            mimeType: "image/png",
          },
        },
      })
    );

    expect(createSessionCalls).toEqual([
      {
        sessionId: "frontend2-demo",
        model: "gpt-5",
      },
    ]);
    expect(prompts[0]).toContain("user request: where do i save?");
    expect(prompts[0]).toContain("screenshot attached: yes");
    expect(prompts[0]).toContain("kb_prompt_version: 1");
    expect(prompts[0]).toMatch(/kb_match_count: \d+/);
    expect(attachmentsSeen).toHaveLength(1);
    expect(Array.isArray(attachmentsSeen[0])).toBe(true);
    const firstAttachment = (attachmentsSeen[0] as Array<Record<string, unknown>>)[0];
    expect(firstAttachment).toMatchObject({
      type: "file",
      displayName: "frontend2-viewport.png",
    });
    expect(typeof firstAttachment.path).toBe("string");
    expect(String(firstAttachment.path)).toMatch(/cursorbuddy-frontend2-demo-.*\.png$/);
    expect(events).toEqual([
      { type: "text", text: "click save [POINT:320,64:save]" },
      { type: "done" },
    ]);
  });

  it("recreates the Copilot session when a cached session is no longer found", async () => {
    let createSessionCount = 0;

    const runtime = createSdkCopilotRuntime({
      client: {
        async createSession() {
          createSessionCount += 1;

          if (createSessionCount === 1) {
            return {
              async sendAndWait() {
                throw new Error(
                  "Request session.send failed with message: Session not found: frontend2-demo"
                );
              },
            };
          }

          return {
            async sendAndWait() {
              return {
                data: {
                  content: "fresh session reply [POINT:none]",
                },
              };
            },
          };
        },
      },
    });

    const events = await collect(
      runtime.respond({
        sessionId: "frontend2-demo",
        transcript: "hello again",
      })
    );

    expect(createSessionCount).toBe(2);
    expect(events).toEqual([
      { type: "text", text: "fresh session reply [POINT:none]" },
      { type: "done" },
    ]);
  });

  it("defaults new sessions to gpt-5.4-mini when no model override is provided", async () => {
    const createSessionCalls: Array<{ sessionId: string; model: string }> = [];

    const runtime = createSdkCopilotRuntime({
      client: {
        async createSession(options) {
          createSessionCalls.push({
            sessionId: options.sessionId,
            model: options.model,
          });

          return {
            async sendAndWait() {
              return {
                data: {
                  content: "vision-capable default [POINT:none]",
                },
              };
            },
          };
        },
      },
    });

    const events = await collect(
      runtime.respond({
        sessionId: "frontend2-demo",
        transcript: "what do you see?",
      })
    );

    expect(createSessionCalls).toEqual([
      {
        sessionId: "frontend2-demo",
        model: "gpt-5.4-mini",
      },
    ]);
    expect(events).toEqual([
      { type: "text", text: "vision-capable default [POINT:none]" },
      { type: "done" },
    ]);
  });
});
