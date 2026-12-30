// @vitest-environment jsdom

import type { Id } from "@cmux/convex/dataModel";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockReconcile } = vi.hoisted(() => ({
  mockReconcile: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useAction: () => mockReconcile,
}));

vi.mock("@cmux/convex/api", () => ({
  api: {
    pve_lxc_actions: {
      reconcileTaskRunVncToken: "pve_lxc_actions.reconcileTaskRunVncToken",
    },
  },
}));

import { useVncTokenRefresh } from "./useVncTokenRefresh";
import { VNC_TOKEN_REFRESH_MIN_INTERVAL_MS } from "@/lib/vnc-token-refresh";

type RefreshFn = () => void;

const RUN_123 = "run-123" as Id<"taskRuns">;

function Harness(props: {
  provider: string | undefined;
  teamSlugOrId?: string | undefined;
  taskRunId?: Id<"taskRuns"> | undefined;
  enabled?: boolean;
  capture: (fn: RefreshFn) => void;
}) {
  const { refreshVncToken } = useVncTokenRefresh({
    teamSlugOrId: props.teamSlugOrId,
    taskRunId: props.taskRunId,
    provider: props.provider,
    enabled: props.enabled,
  });
  props.capture(refreshVncToken);
  return null;
}

describe("useVncTokenRefresh", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;
  let latestRefresh: RefreshFn | null;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      value: true,
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-28T00:00:00Z"));
    mockReconcile.mockReset();
    mockReconcile.mockResolvedValue({ status: "unchanged", updatedCount: 0, skippedCount: 0 });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    latestRefresh = null;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
    container?.remove();
  });

  async function renderHarness(props: {
    provider: string | undefined;
    taskRunId?: Id<"taskRuns"> | undefined;
    enabled?: boolean;
  }) {
    await act(async () => {
      root?.render(
        <Harness
          provider={props.provider}
          teamSlugOrId="team-acme"
          taskRunId={props.taskRunId}
          enabled={props.enabled}
          capture={(fn) => {
            latestRefresh = fn;
          }}
        />
      );
    });
  }

  it("reconciles run B immediately on A -> B prop change while A is in flight", async () => {
    const runB = "run-456" as Id<"taskRuns">;
    mockReconcile.mockImplementationOnce(
      () => new Promise(() => {})
    );
    await renderHarness({ provider: "pve-lxc", taskRunId: RUN_123 });
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    expect(mockReconcile).toHaveBeenLastCalledWith({
      teamSlugOrId: "team-acme",
      taskRunId: RUN_123,
    });

    await renderHarness({ provider: "pve-lxc", taskRunId: runB });
    expect(mockReconcile).toHaveBeenCalledTimes(2);
    expect(mockReconcile).toHaveBeenLastCalledWith({
      teamSlugOrId: "team-acme",
      taskRunId: runB,
    });

    act(() => latestRefresh?.());
    expect(mockReconcile).toHaveBeenCalledTimes(2);
  });

  it("reconciles once on mount for pve-lxc runs", async () => {
    await renderHarness({ provider: "pve-lxc", taskRunId: RUN_123 });
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    expect(mockReconcile).toHaveBeenCalledWith({
      teamSlugOrId: "team-acme",
      taskRunId: RUN_123,
    });
  });

  it.each([
    ["non-pve provider", { provider: "morph", taskRunId: RUN_123 }],
    ["missing taskRunId", { provider: "pve-lxc", taskRunId: undefined }],
    ["disabled", { provider: "pve-lxc", taskRunId: RUN_123, enabled: false }],
  ])("does nothing on mount for %s", async (_label, props) => {
    await renderHarness(props);
    expect(mockReconcile).not.toHaveBeenCalled();
    expect(latestRefresh).not.toBeNull();
    act(() => latestRefresh?.());
    expect(mockReconcile).not.toHaveBeenCalled();
  });

  it("throttles repeat calls inside interval and allows after interval", async () => {
    await renderHarness({ provider: "pve-lxc", taskRunId: RUN_123 });
    expect(mockReconcile).toHaveBeenCalledTimes(1);

    act(() => latestRefresh?.());
    expect(mockReconcile).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(VNC_TOKEN_REFRESH_MIN_INTERVAL_MS + 1);
      latestRefresh?.();
    });
    expect(mockReconcile).toHaveBeenCalledTimes(2);
  });

  it("prevents overlapping calls while a reconcile is in flight", async () => {
    let resolveFirst: ((value: { status: string; updatedCount: number; skippedCount: number }) => void) | undefined;
    mockReconcile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );
    await renderHarness({ provider: "pve-lxc", taskRunId: RUN_123 });
    expect(mockReconcile).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(VNC_TOKEN_REFRESH_MIN_INTERVAL_MS + 1);
      latestRefresh?.();
    });
    expect(mockReconcile).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst?.({ status: "updated", updatedCount: 1, skippedCount: 0 });
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(VNC_TOKEN_REFRESH_MIN_INTERVAL_MS + 1);
      latestRefresh?.();
    });
    expect(mockReconcile).toHaveBeenCalledTimes(2);
  });

  it("handles action rejection with secret-safe warning", async () => {
    const secret = "do-not-log-this-token-123";
    mockReconcile.mockRejectedValueOnce(new Error(`boom tkn=${secret}`));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await renderHarness({ provider: "pve-lxc", taskRunId: RUN_123 });
    await act(async () => {
      await Promise.resolve();
    });

    expect(warnSpy).toHaveBeenCalled();
    const serialized = warnSpy.mock.calls.map((args) => args.map(String).join(" ")).join("\n");
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("tkn=");
  });
});
