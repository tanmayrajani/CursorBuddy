import { afterEach, describe, expect, it } from "vitest";
import { init } from "../src/index";
import { useCursorStore } from "../src/stores/cursor-store";

afterEach(() => {
  document.body.innerHTML = "";
  useCursorStore.getState().setIsOverlayVisible(true);
});

describe("CursorBuddy init", () => {
  it("starts hidden when startHidden is true", () => {
    const buddy = init({ startHidden: true });

    expect(useCursorStore.getState().isOverlayVisible).toBe(false);

    buddy.destroy();
  });
});
