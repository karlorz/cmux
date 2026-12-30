export const VNC_TOKEN_REFRESH_MIN_INTERVAL_MS = 10_000;

/**
 * Decide whether a client VNC token reconcile action should run now.
 * Pure gate shared by mount and recovery callbacks to avoid exec storms.
 */
export function shouldAttemptVncTokenRefresh(options: {
  provider: string | undefined;
  lastAttemptAt: number | null;
  now: number;
  minIntervalMs?: number;
}): boolean {
  if (options.provider !== "pve-lxc") {
    return false;
  }
  if (options.lastAttemptAt === null) {
    return true;
  }
  const minIntervalMs =
    options.minIntervalMs ?? VNC_TOKEN_REFRESH_MIN_INTERVAL_MS;
  return options.now - options.lastAttemptAt >= minIntervalMs;
}
