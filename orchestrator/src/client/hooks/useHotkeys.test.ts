import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useHotkeys } from "./useHotkeys";

const pressOn = (target: EventTarget, init: KeyboardEventInit) => {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }),
  );
};

const textField = () => {
  const input = document.createElement("input");
  document.body.appendChild(input);
  return input;
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useHotkeys in a text field", () => {
  it("still runs a $mod shortcut", () => {
    const handler = vi.fn();
    renderHook(() => useHotkeys({ "$mod+k": handler }));

    pressOn(textField(), { key: "k", code: "KeyK", ctrlKey: true });

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("does not run a plain-letter shortcut, which still runs outside it", () => {
    const handler = vi.fn();
    renderHook(() => useHotkeys({ j: handler }));

    pressOn(textField(), { key: "j", code: "KeyJ" });
    expect(handler).not.toHaveBeenCalled();

    pressOn(document.body, { key: "j", code: "KeyJ" });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
