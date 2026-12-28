import { describe, expect, it } from "vitest";

import { DEFAULT_RFB_WAIT_MS } from "./vnc-preview-recovery";
import {
  shouldAttemptVncTokenRefresh,
  VNC_TOKEN_REFRESH_MIN_INTERVAL_MS,
} from "./vnc-token-refresh";

describe("shouldAttemptVncTokenRefresh", () => {
  it("keeps the throttle interval shorter than one RFB wait window", () => {
    expect(VNC_TOKEN_REFRESH_MIN_INTERVAL_MS).toBeLessThan(DEFAULT_RFB_WAIT_MS);
  });

  it("only runs for pve-lxc providers", () => {
    for (const provider of ["morph", "modal", "e2b", undefined]) {
      expect(
        shouldAttemptVncTokenRefresh({ provider, lastAttemptAt: null, now: 1000 })
      ).toBe(false);
    }
    expect(
      shouldAttemptVncTokenRefresh({ provider: "pve-lxc", lastAttemptAt: null, now: 1000 })
    ).toBe(true);
  });

  it("throttles repeated attempts inside the minimum interval", () => {
    const lastAttemptAt = 50_000;
    expect(
      shouldAttemptVncTokenRefresh({
        provider: "pve-lxc",
        lastAttemptAt,
        now: lastAttemptAt + VNC_TOKEN_REFRESH_MIN_INTERVAL_MS - 1,
      })
    ).toBe(false);
    expect(
      shouldAttemptVncTokenRefresh({
        provider: "pve-lxc",
        lastAttemptAt,
        now: lastAttemptAt + VNC_TOKEN_REFRESH_MIN_INTERVAL_MS,
      })
    ).toBe(true);
  });

  it("does not run on backwards clock jumps within interval window", () => {
    expect(
      shouldAttemptVncTokenRefresh({
        provider: "pve-lxc",
        lastAttemptAt: 50_000,
        now: 40_000,
      })
    ).toBe(false);
  });

  it("respects an explicit minimum interval override", () => {
    expect(
      shouldAttemptVncTokenRefresh({
        provider: "pve-lxc",
        lastAttemptAt: 1000,
        now: 1500,
        minIntervalMs: 1000,
      })
    ).toBe(false);
    expect(
      shouldAttemptVncTokenRefresh({
        provider: "pve-lxc",
        lastAttemptAt: 1000,
        now: 2000,
        minIntervalMs: 1000,
      })
    ).toBe(true);
  });
});
