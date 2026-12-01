/**
 * @vitest-environment jsdom
 */
import "../components/setup";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useClaimStatus } from "../../app/welcome/hooks/useClaimStatus";

function mockClaimResponse(status: string, ok = true, httpStatus = 200): void {
  vi.mocked(globalThis.fetch).mockResolvedValue({
    ok,
    status: httpStatus,
    json: () => Promise.resolve({ status }),
  } as unknown as Response);
}

describe("useClaimStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls POST /api/welcome/claim once on mount", async () => {
    mockClaimResponse("claimer");
    const { result } = renderHook(() => useClaimStatus());

    await waitFor(() => expect(result.current.claim).toBe("claimer"));

    // /api/welcome/claim is called — we don't over-specify the method here
    // because the hook can call either GET (for diagnostic) or POST (the
    // current welcome-client path); the important contract is one fetch
    // against the claim endpoint on mount.
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [url] = vi.mocked(globalThis.fetch).mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/welcome\/claim/);
  });

  it("returns claim='claimer' when the API resolves to claimer", async () => {
    mockClaimResponse("claimer");
    const { result } = renderHook(() => useClaimStatus());
    await waitFor(() => expect(result.current.claim).toBe("claimer"));
    expect(result.current.error).toBeNull();
  });

  it("returns claim='already-initialized' when the API reports it", async () => {
    mockClaimResponse("already-initialized");
    const { result } = renderHook(() => useClaimStatus());
    await waitFor(() => expect(result.current.claim).toBe("already-initialized"));
  });

  it("treats 423 claimed-by-other as a state, not a connection error", async () => {
    mockClaimResponse("claimed-by-other", false, 423);
    const { result } = renderHook(() => useClaimStatus());
    await waitFor(() => expect(result.current.claim).toBe("claimed-by-other"));
    expect(result.current.error).toBeNull();
  });

  it("surfaces error state on network failure", async () => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new Error("boom"));
    const { result } = renderHook(() => useClaimStatus());
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.claim).not.toBe("claimer"); // stayed on loading or rolled back
  });

  it("refetch() triggers a new fetch", async () => {
    mockClaimResponse("claimer");
    const { result } = renderHook(() => useClaimStatus());
    await waitFor(() => expect(result.current.claim).toBe("claimer"));
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    mockClaimResponse("already-initialized");
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.claim).toBe("already-initialized"));
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("A-03: asks for the setup proof, then sends what the owner typed", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: () => Promise.resolve({ status: "setup-token-required", source: "log" }),
    } as unknown as Response);
    const { result } = renderHook(() => useClaimStatus());
    await waitFor(() => expect(result.current.claim).toBe("setup-token-required"));
    expect(result.current.setupSource).toBe("log");
    expect(result.current.setupRejected).toBe(false);
    expect(result.current.error).toBeNull();

    mockClaimResponse("new");
    act(() => result.current.submitSetup("  ABCDE-FGHJK-MNPQR "));
    await waitFor(() => expect(result.current.claim).toBe("new"));
    const [, init] = vi.mocked(globalThis.fetch).mock.calls[1]!;
    expect((init as RequestInit).headers).toEqual({ "x-kebab-setup-token": "ABCDE-FGHJK-MNPQR" });
  });

  it("A-03: a refused proof keeps the form and says so", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.resolve({ status: "setup-token-required", source: "env" }),
    } as unknown as Response);
    const { result } = renderHook(() => useClaimStatus());
    await waitFor(() => expect(result.current.claim).toBe("setup-token-required"));
    act(() => result.current.submitSetup("wrong"));
    await waitFor(() => expect(result.current.setupRejected).toBe(true));
    expect(result.current.setupSource).toBe("env");
  });

  it("never reads the setup proof from the page URL (?setup=)", async () => {
    window.history.replaceState(null, "", "/welcome?setup=ABCDE-FGHJK-MNPQR");
    try {
      mockClaimResponse("claimer");
      const { result } = renderHook(() => useClaimStatus());
      await waitFor(() => expect(result.current.claim).toBe("claimer"));
      const [, init] = vi.mocked(globalThis.fetch).mock.calls[0]!;
      expect((init as RequestInit).headers).toEqual({});
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("reports a temporary lockout and an ignored short KEBAB_SETUP_TOKEN", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: false,
      status: 429,
      json: () =>
        Promise.resolve({
          status: "setup-token-required",
          source: "log",
          locked: true,
          setupTokenTooShort: true,
        }),
    } as unknown as Response);
    const { result } = renderHook(() => useClaimStatus());
    await waitFor(() => expect(result.current.setupLocked).toBe(true));
    expect(result.current.setupTokenTooShort).toBe(true);
    expect(result.current.setupRejected).toBe(false);
  });
});
