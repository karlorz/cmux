import { beforeAll, describe, expect, it, vi } from "vitest";

type TaskRunsModule = typeof import("./taskRuns");

let mod: TaskRunsModule;

beforeAll(async () => {
  vi.stubEnv("STACK_WEBHOOK_SECRET", "test-stack-webhook-secret");
  vi.stubEnv("BASE_APP_URL", "https://app.example.test");
  vi.stubEnv("CMUX_TASK_RUN_JWT_SECRET", "test-jwt-secret-at-least-32-chars-long");
  mod = await import("./taskRuns");
});

describe("taskRuns VNC token internal mutations registration", () => {
  it("registers repairVncTokenInternal as an internal mutation with validators", () => {
    const fn = mod.repairVncTokenInternal;
    expect(fn.isMutation).toBe(true);
    expect(fn.isInternal).toBe(true);
    expect(fn).toHaveProperty("exportArgs", expect.any(Function));
    expect(fn).toHaveProperty("exportReturns", expect.any(Function));
  });

  it("registers restoreVncUrlExactInternal as an internal mutation with validators", () => {
    const fn = mod.restoreVncUrlExactInternal;
    expect(fn.isMutation).toBe(true);
    expect(fn.isInternal).toBe(true);
    expect(fn).toHaveProperty("exportArgs", expect.any(Function));
    expect(fn).toHaveProperty("exportReturns", expect.any(Function));
  });

  it("keeps internal VNC queries and mutations unexposed publicly", () => {
    expect(mod.listVncRunsByContainerInternal.isInternal).toBe(true);
    expect(mod.getVncRefreshTargetForUserInternal.isInternal).toBe(true);
  });
});
