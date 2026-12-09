import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toast } from "./toast";

describe("Toast", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([
    ["success", "success", "status"],
    ["warning", "warning", "status"],
    ["error", "danger", "alert"],
  ] as const)("renders the %s semantic color", (variant, token, role) => {
    render(<Toast variant={variant} onDismiss={vi.fn()}>Message</Toast>);
    expect(screen.getByRole(role)).toHaveClass(`bg-${token}-surface`, "top-4", "right-4");
  });

  it("begins a two-second fade after three seconds", async () => {
    render(<Toast variant="success" onDismiss={vi.fn()}>Message</Toast>);
    await act(() => vi.advanceTimersByTime(2999));
    expect(screen.getByRole("status")).toHaveClass("opacity-100");
    await act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("status")).toHaveClass("opacity-0", "duration-[2000ms]");
  });

  it("disappears after five seconds", async () => {
    const dismiss = vi.fn();
    render(<Toast variant="success" onDismiss={dismiss}>Message</Toast>);
    await act(() => vi.advanceTimersByTime(5000));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it.each(["hover", "focus"])("resets expiry on %s", async (interaction) => {
    const dismiss = vi.fn();
    render(<Toast variant="success" onDismiss={dismiss}>Message</Toast>);
    await act(() => vi.advanceTimersByTime(4000));
    const toast = screen.getByRole("status");
    if (interaction === "hover") fireEvent.mouseEnter(toast);
    else fireEvent.focus(screen.getByRole("button"));
    expect(toast).toHaveClass("opacity-100");
    await act(() => vi.advanceTimersByTime(6000));
    expect(dismiss).not.toHaveBeenCalled();
    if (interaction === "hover") fireEvent.mouseLeave(toast);
    else fireEvent.blur(screen.getByRole("button"));
    await act(() => vi.advanceTimersByTime(4999));
    expect(dismiss).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1));
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("dismisses immediately using X", async () => {
    const dismiss = vi.fn();
    render(<Toast variant="warning" onDismiss={dismiss}>Message</Toast>);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    await act(() => vi.advanceTimersByTime(5000));
    expect(dismiss).toHaveBeenCalledOnce();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("cleans up timers on unmount", async () => {
    const dismiss = vi.fn();
    const view = render(<Toast variant="success" onDismiss={dismiss}>Message</Toast>);
    view.unmount();
    await act(() => vi.advanceTimersByTime(5000));
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("does not restart expiry when the callback changes", async () => {
    const dismiss = vi.fn();
    const view = render(<Toast variant="success" onDismiss={vi.fn()}>Message</Toast>);
    await act(() => vi.advanceTimersByTime(4000));
    view.rerender(<Toast variant="success" onDismiss={dismiss}>Message</Toast>);
    await act(() => vi.advanceTimersByTime(1000));
    expect(dismiss).toHaveBeenCalledOnce();
  });
});
