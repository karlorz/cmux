import { isUuid } from "../_shared/team";

export const VNC_REPAIR_CANDIDATE_LIMIT = 50;

export type VncAllowedBinding = {
  taskRunId: string;
  teamId: string;
  containerName: string;
};

const MAX_VNC_ALLOWED_BINDINGS = 200;
const MAX_VNC_ALLOWED_BINDING_JSON_LENGTH = 65536;
const MAX_VNC_BINDING_FIELD_LENGTH = 256;

function isValidVncAllowedBinding(entry: unknown): entry is VncAllowedBinding {
  if (typeof entry !== "object" || entry === null) {
    return false;
  }
  if (!("taskRunId" in entry) || !("teamId" in entry) || !("containerName" in entry)) {
    return false;
  }
  return (
    typeof entry.taskRunId === "string" &&
    entry.taskRunId.length > 0 &&
    entry.taskRunId.length <= MAX_VNC_BINDING_FIELD_LENGTH &&
    typeof entry.teamId === "string" &&
    entry.teamId.length > 0 &&
    entry.teamId.length <= MAX_VNC_BINDING_FIELD_LENGTH &&
    typeof entry.containerName === "string" &&
    entry.containerName.length > 0 &&
    entry.containerName.length <= MAX_VNC_BINDING_FIELD_LENGTH &&
    entry.containerName === entry.containerName.trim()
  );
}

/**
 * Parses admin-managed CMUX_VNC_CONTAINER_BINDINGS JSON. Convex deployment env
 * is writable only by deployment admin credentials, never by Convex functions
 * or public mutations, so values cannot carry pre-existing row poisoning.
 * Unset, malformed, or oversized input fails closed to an empty allowlist.
 */
export function parseAllowedVncBindings(
  raw: string | undefined,
): VncAllowedBinding[] {
  if (
    !raw ||
    raw.trim().length === 0 ||
    raw.length > MAX_VNC_ALLOWED_BINDING_JSON_LENGTH
  ) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed.length === 0 ||
      parsed.length > MAX_VNC_ALLOWED_BINDINGS ||
      !parsed.every(isValidVncAllowedBinding)
    ) {
      return [];
    }
    return parsed;
  } catch {
    return [];
  }
}

export function hasAllowedVncBinding(
  allowed: ReadonlyArray<VncAllowedBinding>,
  teamId: string,
  taskRunId: string,
  containerName: string,
): boolean {
  return allowed.some(
    (entry) =>
      entry.teamId === teamId &&
      entry.taskRunId === taskRunId &&
      entry.containerName === containerName,
  );
}

export type VncRepairVSCode = {
  provider: string;
  containerName?: string | undefined;
  vncUrl?: string | undefined;
};

export type VncRunLike<TVSCode extends VncRepairVSCode = VncRepairVSCode> = {
  _id: string;
  taskId: string;
  teamId: string;
  vscode?: TVSCode | undefined;
};

export type VncTokenRepairStatus =
  | "conflict"
  | "invalid_url"
  | "unchanged"
  | "update";

export type VncTokenRepairExpected = {
  taskRunId: string;
  taskId: string;
  teamId: string;
  containerName: string;
  previousVncUrl: string;
  replacementVncUrl: string;
};

export type VncUrlRestoreExpected = {
  taskRunId: string;
  taskId: string;
  teamId: string;
  containerName: string;
  currentVncUrl: string;
  restoreVncUrl: string;
};

export type VncTokenRefreshExpected = {
  taskRunId: string;
  taskId: string;
  teamId: string;
  containerName: string;
  token: string;
  expectedOrigin?: string | null;
};

export type VncTokenRepairResult<TVSCode extends VncRepairVSCode> =
  | { status: "conflict" }
  | { status: "invalid_url" }
  | { status: "unchanged" }
  | { status: "update"; vscode: TVSCode };

export type VncTokenRefreshResult<TVSCode extends VncRepairVSCode> =
  | { status: "conflict" }
  | { status: "invalid_url" }
  | { status: "unchanged" }
  | {
      status: "update";
      previousVncUrl: string;
      replacementVncUrl: string;
      vscode: TVSCode;
    };

type VncNestedTarget = {
  prefix: string;
  pathname: string;
  token: string | null;
  entries: Array<[string, string]>;
  otherParams: Array<[string, string]>;
};

type VncUrlTarget = {
  protocol: string;
  hostname: string;
  port: string;
  pathname: string;
  token: string | null;
  otherParams: Array<[string, string]>;
  nested: VncNestedTarget | null;
};

const MAX_TOKEN_LENGTH = 512;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

const AMBIGUOUS_AUTH_QUERY_KEYS = new Set([
  "token",
  "auth",
  "authorization",
  "password",
  "passwd",
  "secret",
  "apikey",
  "api_key",
  "access_token",
  "accesstoken",
  "auth_token",
  "authtoken",
  "credential",
  "credentials",
]);

function isValidToken(token: string): boolean {
  return (
    typeof token === "string" &&
    token.length > 0 &&
    token.length <= MAX_TOKEN_LENGTH &&
    token.trim() === token &&
    !/\s/.test(token) &&
    !CONTROL_CHAR_PATTERN.test(token)
  );
}

function isDisallowedNonTokenKey(normalizedKey: string): boolean {
  return (
    normalizedKey === "tkn" ||
    normalizedKey === "path" ||
    AMBIGUOUS_AUTH_QUERY_KEYS.has(normalizedKey)
  );
}

function parseNestedPath(rawPath: string, outerOrigin: string): VncNestedTarget | null {
  if (
    rawPath.length === 0 ||
    rawPath.trim() !== rawPath ||
    rawPath.includes("#") ||
    CONTROL_CHAR_PATTERN.test(rawPath)
  ) {
    return null;
  }

  let nestedUrl: URL;
  try {
    nestedUrl = new URL(rawPath, outerOrigin);
  } catch {
    return null;
  }

  if (
    nestedUrl.origin !== outerOrigin ||
    nestedUrl.username !== "" ||
    nestedUrl.password !== "" ||
    nestedUrl.hash !== "" ||
    (nestedUrl.pathname !== "/websockify" && nestedUrl.pathname !== "/websockify/")
  ) {
    return null;
  }

  const queryIndex = rawPath.indexOf("?");
  const prefix = queryIndex === -1 ? rawPath : rawPath.slice(0, queryIndex);
  const entries: Array<[string, string]> = [];
  const otherParams: Array<[string, string]> = [];
  const tokens: string[] = [];

  for (const [key, value] of nestedUrl.searchParams.entries()) {
    if (key === "tkn") {
      tokens.push(value);
      entries.push([key, value]);
      continue;
    }
    if (isDisallowedNonTokenKey(key.trim().toLowerCase())) {
      return null;
    }
    entries.push([key, value]);
    otherParams.push([key, value]);
  }

  if (tokens.length > 1 || (tokens.length === 1 && !isValidToken(tokens[0] ?? ""))) {
    return null;
  }

  return {
    prefix,
    pathname: nestedUrl.pathname,
    token: tokens[0] ?? null,
    entries,
    otherParams,
  };
}

function parseVncTokenUrl(raw: string): VncUrlTarget | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.includes("#")) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== ""
  ) {
    return null;
  }

  const pathValues = url.searchParams.getAll("path");
  if (pathValues.length > 1) {
    return null;
  }
  let nested: VncNestedTarget | null = null;
  const pathValue = pathValues[0];
  if (pathValue !== undefined) {
    nested = parseNestedPath(pathValue, url.origin);
    if (!nested) {
      return null;
    }
  }

  const tokens = url.searchParams.getAll("tkn");
  if (tokens.length > 1 || (tokens.length === 1 && !isValidToken(tokens[0] ?? ""))) {
    return null;
  }

  const otherParams: Array<[string, string]> = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (key === "tkn" || key === "path") {
      continue;
    }
    if (isDisallowedNonTokenKey(key.trim().toLowerCase())) {
      return null;
    }
    otherParams.push([key, value]);
  }

  return {
    protocol: url.protocol,
    hostname: url.hostname,
    port: url.port,
    pathname: url.pathname,
    token: tokens[0] ?? null,
    otherParams,
    nested,
  };
}

function haveMatchingPairs(
  previous: Array<[string, string]>,
  replacement: Array<[string, string]>,
): boolean {
  if (previous.length !== replacement.length) {
    return false;
  }
  return previous.every(
    ([key, value], index) =>
      replacement[index]?.[0] === key &&
      replacement[index]?.[1] === value,
  );
}

function haveMatchingRouting(
  previous: VncUrlTarget,
  replacement: VncUrlTarget,
): boolean {
  if (
    previous.protocol !== replacement.protocol ||
    previous.hostname !== replacement.hostname ||
    previous.port !== replacement.port ||
    previous.pathname !== replacement.pathname ||
    !haveMatchingPairs(previous.otherParams, replacement.otherParams)
  ) {
    return false;
  }

  if ((previous.nested === null) !== (replacement.nested === null)) {
    return false;
  }
  if (previous.nested && replacement.nested) {
    return (
      previous.nested.prefix === replacement.nested.prefix &&
      previous.nested.pathname === replacement.nested.pathname &&
      haveMatchingPairs(previous.nested.otherParams, replacement.nested.otherParams)
    );
  }
  return true;
}

export function applyVncTokenToUrl(
  rawVncUrl: string,
  token: string,
): string | null {
  if (!isValidToken(token)) {
    return null;
  }
  const parsed = parseVncTokenUrl(rawVncUrl);
  if (!parsed) {
    return null;
  }

  try {
    const url = new URL(rawVncUrl);
    url.searchParams.set("tkn", token);

    if (parsed.nested) {
      const rebuilt: Array<[string, string]> = [];
      for (const [key, value] of parsed.nested.entries) {
        rebuilt.push(key === "tkn" ? [key, token] : [key, value]);
      }
      if (parsed.nested.token === null) {
        rebuilt.push(["tkn", token]);
      }
      const nestedSearch = new URLSearchParams(rebuilt).toString();
      const nextPathValue =
        parsed.nested.prefix + (nestedSearch.length > 0 ? `?${nestedSearch}` : "");
      url.searchParams.set("path", nextPathValue);
    }

    return url.toString();
  } catch {
    return null;
  }
}

function hasMatchingBinding<TVSCode extends VncRepairVSCode>(
  run: VncRunLike<TVSCode> | null,
  expected: { taskRunId: string; taskId: string; teamId: string; containerName: string },
): run is VncRunLike<TVSCode> & { vscode: TVSCode } {
  return (
    run !== null &&
    run._id === expected.taskRunId &&
    run.taskId === expected.taskId &&
    run.teamId === expected.teamId &&
    run.vscode !== undefined &&
    run.vscode.provider === "pve-lxc" &&
    run.vscode.containerName === expected.containerName
  );
}

export function buildVncTokenRepair<TVSCode extends VncRepairVSCode>(
  run: VncRunLike<TVSCode> | null,
  expected: VncTokenRepairExpected,
): VncTokenRepairResult<TVSCode> {
  if (!hasMatchingBinding(run, expected)) {
    return { status: "conflict" };
  }

  const currentVncUrl = run.vscode.vncUrl;
  if (
    currentVncUrl !== expected.previousVncUrl &&
    currentVncUrl !== expected.replacementVncUrl
  ) {
    return { status: "conflict" };
  }

  const previous = parseVncTokenUrl(expected.previousVncUrl);
  const replacement = parseVncTokenUrl(expected.replacementVncUrl);
  if (
    !previous ||
    !replacement ||
    replacement.token === null ||
    !haveMatchingRouting(previous, replacement)
  ) {
    return { status: "invalid_url" };
  }
  if (
    replacement.nested !== null &&
    (replacement.nested.token === null ||
      replacement.nested.token !== replacement.token)
  ) {
    return { status: "invalid_url" };
  }

  if (currentVncUrl === expected.replacementVncUrl) {
    return { status: "unchanged" };
  }

  return {
    status: "update",
    vscode: { ...run.vscode, vncUrl: expected.replacementVncUrl },
  };
}

export function buildVncUrlRestore<TVSCode extends VncRepairVSCode>(
  run: VncRunLike<TVSCode> | null,
  expected: VncUrlRestoreExpected,
): VncTokenRepairResult<TVSCode> {
  if (!hasMatchingBinding(run, expected)) {
    return { status: "conflict" };
  }

  const currentVncUrl = run.vscode.vncUrl;
  if (
    typeof currentVncUrl !== "string" ||
    (currentVncUrl !== expected.currentVncUrl &&
      currentVncUrl !== expected.restoreVncUrl)
  ) {
    return { status: "conflict" };
  }

  const currentTarget = parseVncTokenUrl(expected.currentVncUrl);
  const restoreTarget = parseVncTokenUrl(expected.restoreVncUrl);
  if (
    !currentTarget ||
    !restoreTarget ||
    !haveMatchingRouting(currentTarget, restoreTarget)
  ) {
    return { status: "invalid_url" };
  }

  if (currentVncUrl === expected.restoreVncUrl) {
    return { status: "unchanged" };
  }

  return {
    status: "update",
    vscode: { ...run.vscode, vncUrl: expected.restoreVncUrl },
  };
}

export function buildVncTokenRefresh<TVSCode extends VncRepairVSCode>(
  run: VncRunLike<TVSCode> | null,
  expected: VncTokenRefreshExpected,
): VncTokenRefreshResult<TVSCode> {
  if (
    !hasMatchingBinding(run, expected) ||
    run.vscode.vncUrl === undefined ||
    run.vscode.vncUrl.length === 0
  ) {
    return { status: "conflict" };
  }

  const currentVncUrl = run.vscode.vncUrl;
  const replacementVncUrl = applyVncTokenToUrl(currentVncUrl, expected.token);
  if (!replacementVncUrl) {
    return { status: "invalid_url" };
  }

  if (expected.expectedOrigin !== undefined && expected.expectedOrigin !== null && expected.expectedOrigin !== "") {
    try {
      const expectedOrigin = new URL(expected.expectedOrigin).origin;
      const currentOrigin = new URL(currentVncUrl).origin;
      if (currentOrigin !== expectedOrigin) {
        return { status: "conflict" };
      }
    } catch {
      return { status: "invalid_url" };
    }
  }

  if (currentVncUrl === replacementVncUrl) {
    return { status: "unchanged" };
  }

  return {
    status: "update",
    previousVncUrl: currentVncUrl,
    replacementVncUrl,
    vscode: { ...run.vscode, vncUrl: replacementVncUrl },
  };
}

export async function executeVncTokenRepair<TVSCode extends VncRepairVSCode>(
  store: {
    getRun: () => Promise<VncRunLike<TVSCode> | null>;
    patchVscode: (vscode: TVSCode, updatedAt: number) => Promise<void>;
  },
  expected: VncTokenRepairExpected,
  now: number = Date.now(),
): Promise<VncTokenRepairStatus> {
  const run = await store.getRun();
  const result = buildVncTokenRepair(run, expected);
  if (result.status === "update") {
    await store.patchVscode(result.vscode, now);
  }
  return result.status;
}

export async function executeVncUrlRestore<TVSCode extends VncRepairVSCode>(
  store: {
    getRun: () => Promise<VncRunLike<TVSCode> | null>;
    patchVscode: (vscode: TVSCode, updatedAt: number) => Promise<void>;
  },
  expected: VncUrlRestoreExpected,
  now: number = Date.now(),
): Promise<VncTokenRepairStatus> {
  const run = await store.getRun();
  const result = buildVncUrlRestore(run, expected);
  if (result.status === "update") {
    await store.patchVscode(result.vscode, now);
  }
  return result.status;
}

export type VncRefreshTargetLookup<
  TRunId extends string = string,
  TTaskId extends string = string,
> = {
  taskRunId: TRunId;
  taskId: TTaskId;
  teamId: string;
  containerName: string;
  vncUrl: string | null;
};

type VncAuthRunLike = {
  _id: string;
  taskId: string;
  teamId: string;
  vscode?: {
    provider: string;
    containerName?: string | undefined;
    vncUrl?: string | undefined;
  } | undefined;
};

export async function findAuthorizedVncRefreshTarget<
  TRun extends VncAuthRunLike,
>(
  deps: {
    getUserSubject: () => Promise<string | null>;
    findTeamIdBySlug: (slug: string) => Promise<string | null>;
    hasTeamMembership: (teamId: string, userId: string) => Promise<boolean>;
    getRunById: (id: string) => Promise<TRun | null>;
  },
  args: { teamSlugOrId: string; taskRunId: string },
): Promise<
  VncRefreshTargetLookup<TRun["_id"], TRun["taskId"]> | null
> {
  const subject = await deps.getUserSubject();
  if (!subject) {
    return null;
  }

  let teamId: string;
  if (isUuid(args.teamSlugOrId)) {
    teamId = args.teamSlugOrId;
  } else {
    teamId = (await deps.findTeamIdBySlug(args.teamSlugOrId)) ?? args.teamSlugOrId;
  }

  if (!(await deps.hasTeamMembership(teamId, subject))) {
    return null;
  }

  const run = await deps.getRunById(args.taskRunId);
  if (
    !run ||
    run.teamId !== teamId ||
    !run.vscode ||
    run.vscode.provider !== "pve-lxc" ||
    !run.vscode.containerName ||
    run.vscode.containerName.trim().length === 0
  ) {
    return null;
  }

  return {
    taskRunId: run._id,
    taskId: run.taskId,
    teamId: run.teamId,
    containerName: run.vscode.containerName,
    vncUrl: run.vscode.vncUrl ?? null,
  };
}

type VncRefreshCandidateLike = {
  taskRunId: string;
  taskId: string;
  teamId: string;
  vncUrl: string | null;
};

type VncRefreshTargetLike = VncRefreshCandidateLike & {
  containerName: string;
};

export type VncReconcileStatus =
  | "not_authorized"
  | "unavailable"
  | "updated"
  | "unchanged"
  | "conflict";

export type VncReconcileResult = {
  status: VncReconcileStatus;
  updatedCount: number;
  skippedCount: number;
};

export type VncReconcileDeps<
  TTarget extends VncRefreshTargetLike = VncRefreshTargetLike,
  TCandidate extends VncRefreshCandidateLike = VncRefreshCandidateLike,
> = {
  getUserSubject: () => Promise<string | null>;
  loadAuthorizedTarget: () => Promise<TTarget | null>;
  loadContainerAuth: (containerName: string) => Promise<
    | { status: "ready"; token: string; vncOrigin: string | null }
    | { status: "unavailable" }
  >;
  listCandidates: (
    teamId: string,
    containerName: string,
  ) => Promise<TCandidate[]>;
  hasConfiguredBinding: (
    teamId: string,
    taskRunId: string,
    containerName: string,
  ) => boolean;
  applyRepair: (args: {
    candidate: TTarget | TCandidate;
    containerName: string;
    previousVncUrl: string;
    replacementVncUrl: string;
  }) => Promise<VncTokenRepairStatus>;
  log?: (message: string) => void;
};

export async function runTaskRunVncReconciliation<
  TTarget extends VncRefreshTargetLike = VncRefreshTargetLike,
  TCandidate extends VncRefreshCandidateLike = VncRefreshCandidateLike,
>(
  deps: VncReconcileDeps<TTarget, TCandidate>,
  _args: { teamSlugOrId: string; taskRunId: string },
): Promise<VncReconcileResult> {
  const subject = await deps.getUserSubject();
  if (!subject) {
    return { status: "not_authorized", updatedCount: 0, skippedCount: 0 };
  }

  const target = await deps.loadAuthorizedTarget();
  if (!target) {
    return { status: "not_authorized", updatedCount: 0, skippedCount: 0 };
  }

  // Exact admin-configured (team, run, container) binding is required before any
  // privileged container token read; run.vscode fields alone are untrusted.
  if (
    !deps.hasConfiguredBinding(
      target.teamId,
      target.taskRunId,
      target.containerName,
    )
  ) {
    return { status: "not_authorized", updatedCount: 0, skippedCount: 0 };
  }

  const containerAuth = await deps.loadContainerAuth(target.containerName);
  if (containerAuth.status !== "ready" || !isValidToken(containerAuth.token)) {
    deps.log?.(
      "[vnc-reconcile] Container VNC token unavailable; leaving stored URLs unchanged",
    );
    return { status: "unavailable", updatedCount: 0, skippedCount: 0 };
  }

  const listed = await deps.listCandidates(target.teamId, target.containerName);
  const candidatesById = new Map<string, TTarget | TCandidate>();
  candidatesById.set(target.taskRunId, target);
  for (const row of listed) {
    if (row.teamId === target.teamId) {
      candidatesById.set(row.taskRunId, row);
    }
  }

  // Target is inserted first, so slicing preserves it while capping the total batch.
  const candidates = Array.from(candidatesById.values()).slice(
    0,
    VNC_REPAIR_CANDIDATE_LIMIT,
  );

  let updatedCount = 0;
  let skippedCount = 0;
  let hadGuardFailure = false;

  for (const candidate of candidates) {
    if (
      !deps.hasConfiguredBinding(
        candidate.teamId,
        candidate.taskRunId,
        target.containerName,
      )
    ) {
      skippedCount += 1;
      continue;
    }

    const refresh = buildVncTokenRefresh(
      {
        _id: candidate.taskRunId,
        taskId: candidate.taskId,
        teamId: candidate.teamId,
        vscode: {
          provider: "pve-lxc",
          containerName: target.containerName,
          vncUrl: candidate.vncUrl ?? undefined,
        },
      },
      {
        taskRunId: candidate.taskRunId,
        taskId: candidate.taskId,
        teamId: target.teamId,
        containerName: target.containerName,
        token: containerAuth.token,
        expectedOrigin: containerAuth.vncOrigin,
      },
    );

    if (refresh.status === "update") {
      const repairStatus = await deps.applyRepair({
        candidate,
        containerName: target.containerName,
        previousVncUrl: refresh.previousVncUrl,
        replacementVncUrl: refresh.replacementVncUrl,
      });
      if (repairStatus === "update") {
        updatedCount += 1;
      } else if (repairStatus === "conflict" || repairStatus === "invalid_url") {
        skippedCount += 1;
        hadGuardFailure = true;
      }
      continue;
    }

    if (refresh.status === "conflict" || refresh.status === "invalid_url") {
      skippedCount += 1;
      hadGuardFailure = true;
    }
  }

  const status: VncReconcileStatus =
    updatedCount > 0
      ? "updated"
      : hadGuardFailure
        ? "conflict"
        : "unchanged";

  if (updatedCount > 0 || skippedCount > 0) {
    deps.log?.(
      `[vnc-reconcile] VNC token reconciliation finished status=${status} updated=${updatedCount} skipped=${skippedCount}`,
    );
  }

  return { status, updatedCount, skippedCount };
}
