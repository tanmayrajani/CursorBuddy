export type ShortcutRequestOutcome = "success" | "error" | "cancelled";
export type ShortcutDeliveryMode = "enqueue" | "immediate";

export interface ShortcutThreadControllerOptions {
  now?: () => number;
  createId?: () => string;
  followupWindowMs?: number;
}

export interface ShortcutRequestPlan {
  sessionId: string;
  requestId: string;
  deliveryMode: ShortcutDeliveryMode;
  interruptedRequestId: string | null;
}

export interface ShortcutRequestResult {
  requestId: string;
  outcome: ShortcutRequestOutcome;
}

const DEFAULT_FOLLOWUP_WINDOW_MS = 120_000;

export function createShortcutThreadController(
  options: ShortcutThreadControllerOptions = {}
) {
  const now = options.now ?? Date.now;
  const createId = options.createId ?? (() => crypto.randomUUID());
  const followupWindowMs = options.followupWindowMs ?? DEFAULT_FOLLOWUP_WINDOW_MS;

  let activeSessionId: string | null = null;
  let activeRequestId: string | null = null;
  let lastSuccessfulResponseAt: number | null = null;

  return {
    prepareRequest(): ShortcutRequestPlan {
      const shouldReuseExistingSession =
        activeSessionId !== null &&
        (
          activeRequestId !== null ||
          (
            lastSuccessfulResponseAt !== null &&
            now() - lastSuccessfulResponseAt <= followupWindowMs
          )
        );

      if (!shouldReuseExistingSession) {
        activeSessionId = createId();
      }

      const sessionId = activeSessionId ?? createId();
      activeSessionId = sessionId;
      const requestId = createId();
      const interruptedRequestId = activeRequestId;
      activeRequestId = requestId;

      return {
        sessionId,
        requestId,
        deliveryMode: interruptedRequestId ? "immediate" : "enqueue",
        interruptedRequestId,
      };
    },

    finishRequest(result: ShortcutRequestResult): void {
      if (result.requestId !== activeRequestId) {
        return;
      }

      activeRequestId = null;
      if (result.outcome === "success") {
        lastSuccessfulResponseAt = now();
      }
    },

    clearThread(): void {
      activeSessionId = null;
      activeRequestId = null;
      lastSuccessfulResponseAt = null;
    },
  };
}

let sharedShortcutThreadController = createShortcutThreadController();

export function getSharedShortcutThreadController() {
  return sharedShortcutThreadController;
}

export function resetSharedShortcutThreadController() {
  sharedShortcutThreadController = createShortcutThreadController();
}
