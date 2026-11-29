/**
 * U12 — one way to name a device: its label, else "Unnamed device · <id4>".
 */
import { describe, it, expect } from "vitest";
import { deviceDisplayName, hasDeviceName } from "@/core/device-name";

describe("U12 — deviceDisplayName", () => {
  it("U12 — a real label is the name", () => {
    expect(deviceDisplayName({ label: "Chief of staff", tokenId: "a0a8c523" })).toBe(
      "Chief of staff"
    );
    expect(deviceDisplayName({ label: "  Claude  " })).toBe("Claude");
  });

  it("U12 — a missing or placeholder label becomes 'Unnamed device · <4 chars>'", () => {
    for (const label of [
      "unnamed",
      "",
      null,
      undefined,
      "AI client a0a8c523",
      "Unnamed client (a0a8c523)",
      "Device a0a8c523",
      "corrupt entry",
    ]) {
      expect(deviceDisplayName({ label, tokenId: "a0a8c523" })).toBe("Unnamed device · a0a8");
    }
    expect(hasDeviceName("AI client a0a8c523")).toBe(false);
    expect(hasDeviceName("AI clients team")).toBe(true);
  });

  it("U12 — falls back to the device id, and to a bare name without any id", () => {
    expect(deviceDisplayName({ label: null, deviceId: "dev_9f3e11" })).toBe(
      "Unnamed device · 9f3e"
    );
    expect(deviceDisplayName({})).toBe("Unnamed device");
  });
});
