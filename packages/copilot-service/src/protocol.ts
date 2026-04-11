import { z } from "zod";

const domSnippetSchema = z.object({
  text: z.string().min(1),
  html: z.string().optional(),
  selector: z.string().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
});

const screenshotSchema = z.object({
  data: z.string().min(1),
  mimeType: z.string().min(1),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

const chatContextSchema = z.object({
  route: z.string().optional(),
  workflow: z.string().optional(),
  appState: z.record(z.string(), z.unknown()).optional(),
  selectedText: z.string().optional(),
  domSnippets: z.array(domSnippetSchema).optional(),
  screenshot: screenshotSchema.optional(),
});

const voiceRequestSchema = z.object({
  input: z.enum(["text", "microphone"]).default("text"),
});

export const copilotChatRequestSchema = z.object({
  sessionId: z.string().min(1),
  transcript: z.string().min(1),
  attachments: z.array(z.string()).optional(),
  context: chatContextSchema.optional(),
  voice: voiceRequestSchema.optional(),
});

const toolUseEventSchema = z.object({
  type: z.literal("tool_use"),
  name: z.string().min(1),
  input: z.record(z.string(), z.unknown()).optional(),
});

const toolResultEventSchema = z.object({
  type: z.literal("tool_result"),
  name: z.string().min(1),
  result: z.string(),
});

const voiceAudioEventSchema = z.object({
  type: z.literal("voice_audio"),
  audioBase64: z.string().min(1),
  mimeType: z.string().min(1),
});

export const copilotServerEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("thinking"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("text"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("done"),
  }),
  z.object({
    type: z.literal("error"),
    error: z.string().min(1),
  }),
  toolUseEventSchema,
  toolResultEventSchema,
  voiceAudioEventSchema,
]);

export type CopilotChatRequest = z.infer<typeof copilotChatRequestSchema>;
export type CopilotServerEvent = z.infer<typeof copilotServerEventSchema>;

export function parseCopilotChatRequest(input: unknown): CopilotChatRequest {
  return copilotChatRequestSchema.parse(input);
}

export function parseCopilotServerEvent(input: unknown): CopilotServerEvent {
  return copilotServerEventSchema.parse(input);
}
