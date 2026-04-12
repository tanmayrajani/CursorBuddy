import { describe, expect, it } from "vitest";
import { createShortcutThreadController } from "../src/lib/shortcut-thread";

describe("shortcut thread controller", () => {
  it("reuses the same session for follow-up asks within 120 seconds of a successful reply", () => {
    let now = 1_000;
    let idCounter = 0;
    const controller = createShortcutThreadController({
      now: () => now,
      createId: () => `id-${++idCounter}`,
    });

    const first = controller.prepareRequest();
    expect(first.sessionId).toBe("id-1");
    expect(first.deliveryMode).toBe("enqueue");

    controller.finishRequest({
      requestId: first.requestId,
      outcome: "success",
    });

    now += 119_000;

    const second = controller.prepareRequest();
    expect(second.sessionId).toBe("id-1");
    expect(second.deliveryMode).toBe("enqueue");
  });

  it("starts fresh after an explicit reset even if the reset capture never produced a request", () => {
    const controller = createShortcutThreadController({
      createId: (() => {
        let idCounter = 0;
        return () => `id-${++idCounter}`;
      })(),
    });

    const first = controller.prepareRequest();
    controller.finishRequest({
      requestId: first.requestId,
      outcome: "success",
    });

    controller.clearThread();

    const next = controller.prepareRequest();
    expect(next.sessionId).toBe("id-3");
    expect(next.interruptedRequestId).toBeNull();
  });

  it("interrupts the active request and switches to immediate delivery for a follow-up", () => {
    const controller = createShortcutThreadController({
      createId: (() => {
        let idCounter = 0;
        return () => `id-${++idCounter}`;
      })(),
    });

    const first = controller.prepareRequest();
    controller.finishRequest({
      requestId: first.requestId,
      outcome: "success",
    });

    const second = controller.prepareRequest();
    const third = controller.prepareRequest();

    expect(third.sessionId).toBe(second.sessionId);
    expect(third.deliveryMode).toBe("immediate");
    expect(third.interruptedRequestId).toBe(second.requestId);
  });
});
