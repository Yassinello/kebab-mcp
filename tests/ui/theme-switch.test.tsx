/**
 * Redesign 2026-11 — Appearance: the dashboard follows the OS by default;
 * Light / Dark / System is a personal choice stored in this browser and
 * applied before the first paint (no flash).
 */
/// <reference lib="dom" />
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { AppearanceControl, applyThemeChoice, readThemeChoice } from "@/../app/components/theme";
import { THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from "@/../app/components/theme-script";

const html = () => document.documentElement;

beforeEach(() => {
  localStorage.clear();
  html().removeAttribute("data-theme");
});
afterEach(() => cleanup());

describe("Appearance", () => {
  it("defaults to System: no stored choice, no forced theme", () => {
    expect(readThemeChoice()).toBe("system");
    render(<AppearanceControl />);
    expect(screen.getByRole("radio", { name: "System" })).toBeChecked();
    expect(screen.getByText("Follows your device.")).toBeInTheDocument();
    expect(html()).not.toHaveAttribute("data-theme");
  });

  it("Dark and Light force the theme on <html> and are remembered", () => {
    render(<AppearanceControl />);
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(html()).toHaveAttribute("data-theme", "dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(html()).toHaveAttribute("data-theme", "light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(screen.getByText("Saved in this browser.")).toBeInTheDocument();
  });

  it("System removes the forced theme and the stored choice (the OS decides again)", () => {
    applyThemeChoice("dark");
    render(<AppearanceControl />);
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "System" }));
    expect(html()).not.toHaveAttribute("data-theme");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it("the before-paint script applies a stored choice, ignores junk and never throws", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    new Function(THEME_INIT_SCRIPT)();
    expect(html()).toHaveAttribute("data-theme", "dark");
    html().removeAttribute("data-theme");
    localStorage.setItem(THEME_STORAGE_KEY, "purple");
    new Function(THEME_INIT_SCRIPT)();
    expect(html()).not.toHaveAttribute("data-theme");
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => new Function(THEME_INIT_SCRIPT)()).not.toThrow();
    spy.mockRestore();
  });

  it("blocked storage: the choice still applies to the page, nothing throws", () => {
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readThemeChoice()).toBe("system");
    expect(() => applyThemeChoice("dark")).not.toThrow();
    expect(html()).toHaveAttribute("data-theme", "dark");
    set.mockRestore();
    get.mockRestore();
  });
});
