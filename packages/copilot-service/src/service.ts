import {
  parseCopilotChatRequest,
  parseCopilotServerEvent,
  type CopilotChatRequest,
  type CopilotServerEvent,
} from "./protocol";

export interface CopilotRuntime {
  respond: (request: CopilotChatRequest) => AsyncIterable<unknown>;
}

export interface CopilotChatService {
  run: (request: unknown) => AsyncIterable<CopilotServerEvent>;
}

export function createCopilotChatService(
  runtime: CopilotRuntime
): CopilotChatService {
  return {
    async *run(request: unknown) {
      const parsedRequest = parseCopilotChatRequest(request);

      for await (const event of runtime.respond(parsedRequest)) {
        yield parseCopilotServerEvent(event);
      }
    },
  };
}
