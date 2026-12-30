import type { RuntimeProvider, SnapshotProvider } from "@cmux/shared/provider-types";

export type SandboxInstanceActivityMetadata = {
  vmid?: number;
  hostname?: string;
  snapshotId?: string;
  snapshotProvider?: SnapshotProvider;
  templateVmid?: number;
  teamId?: string;
  userId?: string;
  isCloudWorkspace?: boolean;
};

export type SandboxInstanceActivityCreateArgs = {
  instanceId: string;
  provider: RuntimeProvider;
} & SandboxInstanceActivityMetadata;

export function canRecordResumeForOwnership(args: {
  teamId: string;
  activityTeamId?: string;
  hasMatchingTaskRun: boolean;
}): boolean {
  if (args.hasMatchingTaskRun) {
    return true;
  }

  return args.activityTeamId === args.teamId;
}

export function buildSandboxInstanceActivityMetadata(
  args: SandboxInstanceActivityMetadata,
): SandboxInstanceActivityMetadata {
  const metadata: SandboxInstanceActivityMetadata = {};

  if (args.vmid !== undefined) {
    metadata.vmid = args.vmid;
  }
  if (args.hostname !== undefined) {
    metadata.hostname = args.hostname;
  }
  if (args.snapshotId !== undefined) {
    metadata.snapshotId = args.snapshotId;
  }
  if (args.snapshotProvider !== undefined) {
    metadata.snapshotProvider = args.snapshotProvider;
  }
  if (args.templateVmid !== undefined) {
    metadata.templateVmid = args.templateVmid;
  }
  if (args.teamId !== undefined) {
    metadata.teamId = args.teamId;
  }
  if (args.userId !== undefined) {
    metadata.userId = args.userId;
  }
  if (args.isCloudWorkspace !== undefined) {
    metadata.isCloudWorkspace = args.isCloudWorkspace;
  }

  return metadata;
}

export function buildSandboxInstanceActivityInsert(
  args: SandboxInstanceActivityCreateArgs,
  createdAt: number,
): SandboxInstanceActivityCreateArgs & { createdAt: number } {
  return {
    instanceId: args.instanceId,
    provider: args.provider,
    ...buildSandboxInstanceActivityMetadata(args),
    createdAt,
  };
}

export type SandboxActivityNonOwnershipPatch = Omit<
  SandboxInstanceActivityMetadata,
  "teamId" | "userId"
>;

// Public writers must never grant or transfer team ownership used by VNC token refresh.
export function buildPublicCreateActivityInsert(
  args: SandboxInstanceActivityCreateArgs,
  createdAt: number,
): SandboxInstanceActivityCreateArgs & { createdAt: number } {
  if (args.provider === "pve-lxc" || args.instanceId.startsWith("pvelxc-")) {
    return buildSandboxInstanceActivityInsert(
      { ...args, teamId: undefined, userId: undefined },
      createdAt,
    );
  }
  return buildSandboxInstanceActivityInsert(args, createdAt);
}

export function buildPublicCreateActivityPatch(
  args: SandboxInstanceActivityMetadata,
): SandboxActivityNonOwnershipPatch {
  const {
    vmid,
    hostname,
    snapshotId,
    snapshotProvider,
    templateVmid,
    isCloudWorkspace,
  } = buildSandboxInstanceActivityMetadata(args);
  return {
    ...(vmid !== undefined ? { vmid } : {}),
    ...(hostname !== undefined ? { hostname } : {}),
    ...(snapshotId !== undefined ? { snapshotId } : {}),
    ...(snapshotProvider !== undefined ? { snapshotProvider } : {}),
    ...(templateVmid !== undefined ? { templateVmid } : {}),
    ...(isCloudWorkspace !== undefined ? { isCloudWorkspace } : {}),
  };
}

export function buildPublicResumeActivityInsert(
  args: { instanceId: string; provider: RuntimeProvider; teamId?: string },
  now: number,
): {
  instanceId: string;
  provider: RuntimeProvider;
  lastResumedAt: number;
  teamId?: string;
  createdAt: number;
} {
  return {
    instanceId: args.instanceId,
    provider: args.provider,
    lastResumedAt: now,
    ...(args.provider !== "pve-lxc" && args.teamId !== undefined
      ? { teamId: args.teamId }
      : {}),
    createdAt: now,
  };
}

// Internal create fills missing ownership but never overwrites a recorded owner.
export function buildRecordCreateInternalPatch(
  existing: { teamId?: string | undefined; userId?: string | undefined },
  args: SandboxInstanceActivityMetadata,
): SandboxInstanceActivityMetadata {
  const { teamId, userId, ...rest } = buildSandboxInstanceActivityMetadata(args);
  return {
    ...rest,
    ...(existing.teamId === undefined && teamId !== undefined ? { teamId } : {}),
    ...(existing.userId === undefined && userId !== undefined ? { userId } : {}),
  };
}
