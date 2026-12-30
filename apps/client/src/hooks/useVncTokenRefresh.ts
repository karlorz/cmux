import type { Id } from "@cmux/convex/dataModel";
import { api } from "@cmux/convex/api";
import { useAction } from "convex/react";
import { useCallback, useEffect, useRef } from "react";

import { shouldAttemptVncTokenRefresh } from "@/lib/vnc-token-refresh";

/**
 * Reconciles taskRun.vscode.vncUrl with the current PVE LXC container token.
 *
 * Runs once on mount for pve-lxc runs and on demand from VNC recovery callbacks.
 * Never receives or logs tokens on the client; Convex writes the fresh URL and
 * reactive taskRuns.get updates the iframe src.
 */
export function useVncTokenRefresh({
  teamSlugOrId,
  taskRunId,
  provider,
  enabled = true,
}: {
  teamSlugOrId: string | undefined;
  taskRunId: Id<"taskRuns"> | undefined;
  provider: string | undefined;
  enabled?: boolean;
}): { refreshVncToken: () => void } {
  const reconcile = useAction(api.pve_lxc_actions.reconcileTaskRunVncToken);
  const lastAttemptByTargetRef = useRef(new Map<string, number>());
  const inFlightTargetsRef = useRef(new Set<string>());

  const refreshVncToken = useCallback(() => {
    if (!enabled || !teamSlugOrId || !taskRunId || provider !== "pve-lxc") {
      return;
    }
    const targetKey = `${teamSlugOrId}\u0000${taskRunId}`;
    if (inFlightTargetsRef.current.has(targetKey)) {
      return;
    }
    const now = Date.now();
    if (
      !shouldAttemptVncTokenRefresh({
        provider,
        lastAttemptAt: lastAttemptByTargetRef.current.get(targetKey) ?? null,
        now,
      })
    ) {
      return;
    }

    inFlightTargetsRef.current.add(targetKey);
    lastAttemptByTargetRef.current.set(targetKey, now);

    void reconcile({ teamSlugOrId, taskRunId })
      .then((result) => {
        if (result.updatedCount > 0) {
          console.info(
            `[useVncTokenRefresh] Refreshed VNC URL for ${result.updatedCount} run(s)`
          );
        }
      })
      .catch((error: unknown) => {
        console.warn(
          "[useVncTokenRefresh] VNC token reconcile failed:",
          error instanceof Error ? error.name : "unknown"
        );
      })
      .finally(() => {
        inFlightTargetsRef.current.delete(targetKey);
      });
  }, [enabled, provider, reconcile, taskRunId, teamSlugOrId]);

  useEffect(() => {
    refreshVncToken();
  }, [refreshVncToken]);

  return { refreshVncToken };
}
