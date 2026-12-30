// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/persistentIframeManager", () => ({
  persistentIframeManager: {
    reloadIframe: vi.fn(() => true),
    getIframeElement: vi.fn(() => null),
  },
}));

import { useVncPreviewRecovery } from "./useVncPreviewRecovery";
import { DEFAULT_RFB_WAIT_MS } from "@/lib/vnc-preview-recovery";

type HookResult = ReturnType<typeof useVncPreviewRecovery>;

function Harness(props: {
  browserUrl: string;
  onRecoveryRefresh: () => void;
  capture: (result: HookResult) => void;
}) {
  const result = useVncPreviewRecovery({
    persistKey: "test-vnc-key",
    browserUrl: props.browserUrl,
    onRecoveryRefresh: props.onRecoveryRefresh,
  });
  props.capture(result);
  return null;
}

describe("useVncPreviewRecovery onRecoveryRefresh", () => {
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;
  let latest: HookResult | null;
  const vncUrl = "https://port-39380-pvelxc-abc.example.test/vnc.html?tkn=tok&autoconnect=1&resize=scale";

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      value: true,
    });
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    latest = null;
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

  async function renderHook(browserUrl: string, onRecoveryRefresh: () => void) {
    await act(async () => {
      root?.render(
        <Harness
          browserUrl={browserUrl}
          onRecoveryRefresh={onRecoveryRefresh}
          capture={(result) => {
            latest = result;
          }}
        />
      );
    });
  }

  it("calls onRecoveryRefresh on manual retry", async () => {
    const onRecoveryRefresh = vi.fn();
    await renderHook(vncUrl, onRecoveryRefresh);

    act(() => {
      latest?.retry();
    });
    expect(onRecoveryRefresh).toHaveBeenCalledTimes(1);
  });

  it("calls onRecoveryRefresh when RFB wait times out after iframe load", async () => {
    const onRecoveryRefresh = vi.fn();
    await renderHook(vncUrl, onRecoveryRefresh);

    act(() => {
      latest?.onIframeLoad();
    });
    expect(onRecoveryRefresh).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(DEFAULT_RFB_WAIT_MS + 50);
    });
    expect(onRecoveryRefresh).toHaveBeenCalledTimes(1);
  });

  it("does not call onRecoveryRefresh when recovery is disabled", async () => {
    const onRecoveryRefresh = vi.fn();
    await renderHook("https://workspace.example.test/", onRecoveryRefresh);

    act(() => {
      latest?.onIframeLoad();
      latest?.retry();
    });
    expect(onRecoveryRefresh).not.toHaveBeenCalled();
  });
});
