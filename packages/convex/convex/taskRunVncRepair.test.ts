import { describe, expect, it } from "vitest";
import {
  applyVncTokenToUrl,
  buildVncTokenRefresh,
  buildVncTokenRepair,
  buildVncUrlRestore,
  executeVncTokenRepair,
  executeVncUrlRestore,
  findAuthorizedVncRefreshTarget,
  hasTrustedContainerOwnership,
  runTaskRunVncReconciliation,
  VNC_REPAIR_CANDIDATE_LIMIT,
  type VncReconcileDeps,
  type VncRunLike,
  type VncTokenRefreshExpected,
  type VncUrlRestoreExpected,
} from "./taskRunVncRepair";

const baseOrigin = "https://port-39380-pvelxc-123.example.test";
const oldUrl = `${baseOrigin}/?tkn=old-token`;
const newUrl = `${baseOrigin}/?tkn=new-token`;

const viewerOldUrl =
  `${baseOrigin}/vnc.html?tkn=old-token&autoconnect=1&resize=scale` +
  `&path=websockify%3Ftkn%3Dold-token`;
const viewerNewUrl =
  `${baseOrigin}/vnc.html?tkn=new-token&autoconnect=1&resize=scale` +
  `&path=websockify%3Ftkn%3Dnew-token`;

const run = {
  _id: "run-1",
  taskId: "task-1",
  teamId: "team-1",
  vscode: {
    provider: "pve-lxc",
    containerName: "pvelxc-123",
    status: "running",
    statusMessage: "Ready",
    workspaceUrl: "https://workspace.example.test/",
    xtermUrl: "https://terminal.example.test/",
    keepAlive: true,
    scheduledStopAt: 1000,
    vncUrl: oldUrl,
  },
};

const expected = {
  taskRunId: "run-1",
  taskId: "task-1",
  teamId: "team-1",
  containerName: "pvelxc-123",
  previousVncUrl: oldUrl,
  replacementVncUrl: newUrl,
};

function makeRunWithVncUrl(vncUrl: string) {
  return { ...run, vscode: { ...run.vscode, vncUrl } };
}

describe("buildVncTokenRepair", () => {
  it("preserves the latest sibling metadata while replacing only the token URL", () => {
    const current = {
      ...run,
      vscode: { ...run.vscode, statusMessage: "Updated concurrently" },
    };
    expect(buildVncTokenRepair(current, expected)).toEqual({
      status: "update",
      vscode: { ...current.vscode, vncUrl: newUrl },
    });
  });

  it.each([
    ["missing run", null],
    ["different run", { ...run, _id: "run-2" }],
    ["different task", { ...run, taskId: "task-2" }],
    ["different team", { ...run, teamId: "team-2" }],
    ["missing metadata", { ...run, vscode: undefined }],
    ["different provider", { ...run, vscode: { ...run.vscode, provider: "morph" } }],
    ["different container", { ...run, vscode: { ...run.vscode, containerName: "pvelxc-456" } }],
    ["stale URL", { ...run, vscode: { ...run.vscode, vncUrl: `${oldUrl}&other=1` } }],
  ])("rejects a %s", (_label, current) => {
    expect(buildVncTokenRepair(current, expected)).toEqual({ status: "conflict" });
  });

  it("allows a retry when the target URL is already present on the same binding", () => {
    expect(buildVncTokenRepair({ ...run, vscode: { ...run.vscode, vncUrl: newUrl } }, expected))
      .toEqual({ status: "unchanged" });
    expect(buildVncTokenRepair({ ...run, taskId: "task-2", vscode: { ...run.vscode, vncUrl: newUrl } }, expected))
      .toEqual({ status: "conflict" });
  });

  it.each([
    ["an empty token", `${baseOrigin}/?tkn=`],
    ["a missing token", `${baseOrigin}/`],
    ["duplicate tokens", `${newUrl}&tkn=another`],
    ["a changed hostname", `https://other.example.test/?tkn=new-token`],
    ["a changed protocol", `http://port-39380-pvelxc-123.example.test/?tkn=new-token`],
    ["a changed path", `${baseOrigin}/vnc.html?tkn=new-token`],
    ["an added option", `${newUrl}&resize=scale`],
    ["a fragment", `${newUrl}#section`],
    ["embedded username", `https://user@port-39380-pvelxc-123.example.test/?tkn=new-token`],
    ["embedded password", `https://user:pass@port-39380-pvelxc-123.example.test/?tkn=new-token`],
    ["a changed port", `https://port-39380-pvelxc-123.example.test:8443/?tkn=new-token`],
    ["a non-http protocol", `ftp://port-39380-pvelxc-123.example.test/?tkn=new-token`],
    ["an invalid URL", "not-a-url"],
  ])("rejects %s", (_label, replacementVncUrl) => {
    expect(buildVncTokenRepair(run, { ...expected, replacementVncUrl }))
      .toEqual({ status: "invalid_url" });
  });

  it("preserves non-authentication query parameters", () => {
    const previousVncUrl = `${oldUrl}&resize=scale&quality=9`;
    const replacementVncUrl = `${newUrl}&resize=scale&quality=9`;
    expect(buildVncTokenRepair(
      makeRunWithVncUrl(previousVncUrl),
      { ...expected, previousVncUrl, replacementVncUrl },
    ).status).toBe("update");
    expect(buildVncTokenRepair(
      makeRunWithVncUrl(previousVncUrl),
      { ...expected, previousVncUrl, replacementVncUrl: `${newUrl}&resize=remote&quality=9` },
    ).status).toBe("invalid_url");
  });

  it("treats an identical existing token URL as a no-op", () => {
    expect(buildVncTokenRepair(run, { ...expected, replacementVncUrl: oldUrl }))
      .toEqual({ status: "unchanged" });
  });

  it("requires exact previous URL bytes before updating", () => {
    const equivalentUrl = "https://port-39380-pvelxc-123.example.test/?tkn=old%2Dtoken";
    expect(buildVncTokenRepair(run, { ...expected, previousVncUrl: equivalentUrl }))
      .toEqual({ status: "conflict" });
  });

  it("rejects ambiguous outer authentication parameters", () => {
    for (const suffix of ["&token=old-token", "&TKN=old-token", "& TKN=old-token", "&password=x"]) {
      const previousVncUrl = `${oldUrl}${suffix}`;
      const replacementVncUrl = `${newUrl}${suffix}`;
      expect(buildVncTokenRepair(
        makeRunWithVncUrl(previousVncUrl),
        { ...expected, previousVncUrl, replacementVncUrl },
      ).status).toBe("invalid_url");
    }
  });

  it("allows http routing when protocol and host match on both URLs", () => {
    const prev = `http://10.0.0.5:39380/vnc.html?tkn=old-token`;
    const next = `http://10.0.0.5:39380/vnc.html?tkn=new-token`;
    expect(buildVncTokenRepair(
      makeRunWithVncUrl(prev),
      { ...expected, previousVncUrl: prev, replacementVncUrl: next },
    ).status).toBe("update");
  });

  describe("nested path tokens", () => {
    it("updates both outer tkn and nested path tkn on a stored viewer URL", () => {
      expect(buildVncTokenRepair(
        makeRunWithVncUrl(viewerOldUrl),
        { ...expected, previousVncUrl: viewerOldUrl, replacementVncUrl: viewerNewUrl },
      )).toEqual({
        status: "update",
        vscode: { ...run.vscode, vncUrl: viewerNewUrl },
      });
    });

    it("preserves leading slash and nested non-token parameters in path", () => {
      const previousVncUrl =
        `${baseOrigin}/vnc.html?tkn=old-token&autoconnect=1&path=${encodeURIComponent("websockify?foo=bar&tkn=old-token")}`;
      const expectedReplacement =
        `${baseOrigin}/vnc.html?tkn=new-token&autoconnect=1&path=${encodeURIComponent("websockify?foo=bar&tkn=new-token")}`;
      const slashPrev =
        `${baseOrigin}/vnc.html?tkn=old-token&path=${encodeURIComponent("/websockify?tkn=old-token&foo=bar")}`;
      const slashRepl =
        `${baseOrigin}/vnc.html?tkn=new-token&path=${encodeURIComponent("/websockify?tkn=new-token&foo=bar")}`;

      expect(buildVncTokenRepair(
        makeRunWithVncUrl(previousVncUrl),
        { ...expected, previousVncUrl, replacementVncUrl: expectedReplacement },
      ).status).toBe("update");
      expect(buildVncTokenRepair(
        makeRunWithVncUrl(slashPrev),
        { ...expected, previousVncUrl: slashPrev, replacementVncUrl: slashRepl },
      ).status).toBe("update");
    });

    it("supports tokenless previous URL and heals inconsistent previous outer/nested tokens", () => {
      const tokenlessPrev = `${baseOrigin}/vnc.html?autoconnect=1&resize=scale`;
      const mixedPrev =
        `${baseOrigin}/vnc.html?tkn=stale-a&autoconnect=1` +
        `&path=${encodeURIComponent("websockify?tkn=stale-b")}`;
      const mixedRepl =
        `${baseOrigin}/vnc.html?tkn=new-token&autoconnect=1` +
        `&path=${encodeURIComponent("websockify?tkn=new-token")}`;

      const tokenizedRepl = `${baseOrigin}/vnc.html?autoconnect=1&resize=scale&tkn=new-token`;
      expect(buildVncTokenRepair(
        makeRunWithVncUrl(tokenlessPrev),
        { ...expected, previousVncUrl: tokenlessPrev, replacementVncUrl: tokenizedRepl },
      )).toEqual({
        status: "update",
        vscode: { ...run.vscode, vncUrl: tokenizedRepl },
      });

      expect(buildVncTokenRepair(
        makeRunWithVncUrl(mixedPrev),
        { ...expected, previousVncUrl: mixedPrev, replacementVncUrl: mixedRepl },
      ).status).toBe("update");
    });

    it("rejects a replacement whose nested path token is missing or differs from outer tkn", () => {
      const pathOnlyPrev = `${baseOrigin}/vnc.html?path=websockify`;
      const cases = [
        `${baseOrigin}/vnc.html?tkn=new-token&path=websockify`,
        `${baseOrigin}/vnc.html?tkn=new-token&path=${encodeURIComponent("websockify?tkn=other-token")}`,
        `${baseOrigin}/vnc.html?path=websockify`,
      ];
      expect(
        buildVncTokenRepair(
          makeRunWithVncUrl(pathOnlyPrev),
          { ...expected, previousVncUrl: pathOnlyPrev, replacementVncUrl: cases[0] },
        ).status,
      ).toBe("invalid_url");

      for (const replacementVncUrl of cases.slice(1)) {
        expect(
          buildVncTokenRepair(
            makeRunWithVncUrl(viewerOldUrl),
            { ...expected, previousVncUrl: viewerOldUrl, replacementVncUrl },
          ).status,
        ).toBe("invalid_url");
      }
    });

    it("rejects adding or removing path between previous and replacement", () => {
      expect(buildVncTokenRepair(
        makeRunWithVncUrl(oldUrl),
        { ...expected, previousVncUrl: oldUrl, replacementVncUrl: viewerNewUrl },
      ).status).toBe("invalid_url");

      expect(buildVncTokenRepair(
        makeRunWithVncUrl(viewerOldUrl),
        { ...expected, previousVncUrl: viewerOldUrl, replacementVncUrl: newUrl },
      ).status).toBe("invalid_url");
    });

    it("rejects path base or nested routing changes", () => {
      const slashBaseRepl =
        `${baseOrigin}/vnc.html?tkn=new-token&autoconnect=1&resize=scale` +
        `&path=${encodeURIComponent("/websockify?tkn=new-token")}`;
      const changedNestedOption =
        `${baseOrigin}/vnc.html?tkn=new-token&autoconnect=1&resize=scale` +
        `&path=${encodeURIComponent("websockify?foo=2&tkn=new-token")}`;
      const withFooPrev =
        `${baseOrigin}/vnc.html?tkn=old-token&autoconnect=1&resize=scale` +
        `&path=${encodeURIComponent("websockify?foo=1&tkn=old-token")}`;

      expect(buildVncTokenRepair(
        makeRunWithVncUrl(viewerOldUrl),
        { ...expected, previousVncUrl: viewerOldUrl, replacementVncUrl: slashBaseRepl },
      ).status).toBe("invalid_url");

      expect(buildVncTokenRepair(
        makeRunWithVncUrl(withFooPrev),
        { ...expected, previousVncUrl: withFooPrev, replacementVncUrl: changedNestedOption },
      ).status).toBe("invalid_url");
    });

    it.each([
      ["external https path", "https://evil.example/websockify?tkn=old-token"],
      ["protocol-relative external path", "//evil.example/websockify?tkn=old-token"],
      ["different port path", "https://port-39380-pvelxc-123.example.test:8443/websockify?tkn=old-token"],
      ["non-websockify path", "other?tkn=old-token"],
      ["vnc.html path", "/vnc.html?tkn=old-token"],
      ["nested tkn empty", "websockify?tkn="],
      ["nested duplicate tkn", "websockify?tkn=a&tkn=b"],
      ["nested token key", "websockify?token=old-token"],
      ["nested TKN case variant", "websockify?TKN=old-token"],
      ["nested fragment", "websockify?tkn=old-token#frag"],
      ["nested auth key", "websockify?auth=1&tkn=old-token"],
      ["empty path value", ""],
    ])("rejects unsafe nested path: %s", (_label, rawPath) => {
      const previousVncUrl = `${oldUrl}&path=${encodeURIComponent(rawPath)}`;
      const replacementVncUrl = `${newUrl}&path=${encodeURIComponent(rawPath.replaceAll("old-token", "new-token"))}`;
      expect(buildVncTokenRepair(
        makeRunWithVncUrl(previousVncUrl),
        { ...expected, previousVncUrl, replacementVncUrl },
      ).status).toBe("invalid_url");
    });

    it("rejects duplicate path parameters", () => {
      const previousVncUrl = `${oldUrl}&path=websockify&path=websockify`;
      const replacementVncUrl = `${newUrl}&path=websockify&path=websockify`;
      expect(buildVncTokenRepair(
        makeRunWithVncUrl(previousVncUrl),
        { ...expected, previousVncUrl, replacementVncUrl },
      ).status).toBe("invalid_url");
    });
  });
});

describe("applyVncTokenToUrl", () => {
  it("sets outer tkn and updates existing nested path tkn consistently", () => {
    expect(applyVncTokenToUrl(viewerOldUrl, "fresh-token")).toBe(
      `${baseOrigin}/vnc.html?tkn=fresh-token&autoconnect=1&resize=scale` +
        `&path=${encodeURIComponent("websockify?tkn=fresh-token")}`,
    );
  });

  it("appends nested tkn when path has no query yet and keeps path prefix", () => {
    expect(applyVncTokenToUrl(`${baseOrigin}/vnc.html?autoconnect=1&path=/websockify`, "fresh-token")).toBe(
      `${baseOrigin}/vnc.html?autoconnect=1&path=${encodeURIComponent("/websockify?tkn=fresh-token")}&tkn=fresh-token`,
    );
  });

  it("supports http service URLs and bare origins like vncUrlWithToken", () => {
    expect(applyVncTokenToUrl("http://pvelxc-abc.local:39380", "token-123")).toBe(
      "http://pvelxc-abc.local:39380/?tkn=token-123",
    );
  });

  it.each([
    ["invalid URL", "not-a-url", "fresh-token"],
    ["empty token", oldUrl, ""],
    ["whitespace token", oldUrl, "  "],
    ["token with inner whitespace", oldUrl, "tok en"],
    ["token with newline", oldUrl, "tok\nen"],
    ["overlong token", oldUrl, "x".repeat(513)],
    ["ambiguous outer path", `${oldUrl}&path=https%3A%2F%2Fevil.example%2Fwebsockify`, "fresh-token"],
    ["ambiguous outer token", `${oldUrl}&token=other`, "fresh-token"],
  ])("returns null for %s", (_label, rawUrl, token) => {
    expect(applyVncTokenToUrl(rawUrl, token)).toBeNull();
  });
});

describe("buildVncTokenRefresh", () => {
  const refreshExpected = {
    taskRunId: "run-1",
    taskId: "task-1",
    teamId: "team-1",
    containerName: "pvelxc-123",
    token: "fresh-token",
    expectedOrigin: baseOrigin,
  };

  it("rotates stale outer and nested tokens to the current container token", () => {
    const result = buildVncTokenRefresh(makeRunWithVncUrl(viewerOldUrl), refreshExpected);
    expect(result).toEqual({
      status: "update",
      previousVncUrl: viewerOldUrl,
      replacementVncUrl: viewerNewUrl.replaceAll("new-token", "fresh-token"),
      vscode: { ...run.vscode, vncUrl: viewerNewUrl.replaceAll("new-token", "fresh-token") },
    });
  });

  it("adds a token to a tokenless stored viewer URL", () => {
    const bareViewer = `${baseOrigin}/vnc.html?autoconnect=1&resize=scale`;
    const result = buildVncTokenRefresh(makeRunWithVncUrl(bareViewer), refreshExpected);
    expect(result.status).toBe("update");
    if (result.status === "update") {
      expect(result.previousVncUrl).toBe(bareViewer);
      expect(result.replacementVncUrl).toBe(`${bareViewer}&tkn=fresh-token`);
      expect(result.vscode.statusMessage).toBe("Ready");
      expect(result.vscode.keepAlive).toBe(true);
      expect(result.vscode.scheduledStopAt).toBe(1000);
    }
  });

  it("returns unchanged when outer and nested tokens already match the current token", () => {
    const current = applyVncTokenToUrl(viewerOldUrl, "fresh-token");
    expect(current).not.toBeNull();
    expect(buildVncTokenRefresh(
      makeRunWithVncUrl(current ?? ""),
      refreshExpected,
    )).toEqual({ status: "unchanged" });
  });

  it("heals inconsistent outer and nested tokens even when one already matches", () => {
    const mixed =
      `${baseOrigin}/vnc.html?tkn=fresh-token&autoconnect=1` +
      `&path=${encodeURIComponent("websockify?tkn=stale")}`;
    const result = buildVncTokenRefresh(makeRunWithVncUrl(mixed), refreshExpected);
    expect(result.status).toBe("update");
    if (result.status === "update") {
      expect(result.replacementVncUrl).toBe(applyVncTokenToUrl(mixed, "fresh-token"));
    }
  });

  const refreshConflictCases: Array<[
    string,
    VncRunLike | null,
    VncTokenRefreshExpected,
  ]> = [
    ["missing run", null, refreshExpected],
    ["different run", { ...run, _id: "run-2" }, refreshExpected],
    ["different task", { ...run, taskId: "task-2" }, refreshExpected],
    ["different team", { ...run, teamId: "team-2" }, refreshExpected],
    ["different provider", { ...run, vscode: { ...run.vscode, provider: "e2b" } }, refreshExpected],
    ["different container", { ...run, vscode: { ...run.vscode, containerName: "pvelxc-999" } }, refreshExpected],
    ["missing vncUrl", { ...run, vscode: { ...run.vscode, vncUrl: undefined } }, refreshExpected],
    ["reassigned origin", makeRunWithVncUrl(oldUrl), { ...refreshExpected, expectedOrigin: "https://other-host.example.test" }],
  ];

  it.each(refreshConflictCases)("returns conflict without writing for %s", (_label, current, exp) => {
    expect(buildVncTokenRefresh(current, exp)).toEqual({ status: "conflict" });
  });

  it.each([
    ["malformed stored URL", "not-a-url"],
    ["ambiguous stored token", `${oldUrl}&tkn=second`],
    ["ambiguous stored token alias", `${oldUrl}&token=alias`],
    ["unsafe nested path", `${oldUrl}&path=${encodeURIComponent("https://evil.example/websockify")}`],
  ])("fails closed with invalid_url for %s", (_label, vncUrl) => {
    expect(buildVncTokenRefresh(makeRunWithVncUrl(vncUrl), refreshExpected))
      .toEqual({ status: "invalid_url" });
  });

  it("fails closed with invalid_url for an invalid fresh token", () => {
    expect(buildVncTokenRefresh(
      makeRunWithVncUrl(oldUrl),
      { ...refreshExpected, token: "bad token\n" },
    )).toEqual({ status: "invalid_url" });
  });
});

describe("executeVncTokenRepair", () => {
  it("patches only vscode and updatedAt on update", async () => {
    const patches: Array<{ vscode: unknown; updatedAt: number }> = [];
    const status = await executeVncTokenRepair(
      {
        getRun: async () => run,
        patchVscode: async (vscode, updatedAt) => {
          patches.push({ vscode, updatedAt });
        },
      },
      expected,
      123456,
    );
    expect(status).toBe("update");
    expect(patches).toEqual([
      { vscode: { ...run.vscode, vncUrl: newUrl }, updatedAt: 123456 },
    ]);
  });

  it.each([
    ["conflict", makeRunWithVncUrl("https://port-39380-pvelxc-123.example.test/?tkn=someone-else"), expected],
    ["invalid_url", run, { ...expected, replacementVncUrl: `${newUrl}&extra=1` }],
    ["unchanged", run, { ...expected, replacementVncUrl: oldUrl }],
  ])("never patches on %s", async (expectedStatus, currentRun, exp) => {
    let patchCount = 0;
    const status = await executeVncTokenRepair(
      {
        getRun: async () => currentRun,
        patchVscode: async () => {
          patchCount += 1;
        },
      },
      exp,
      999,
    );
    expect(status).toBe(expectedStatus);
    expect(patchCount).toBe(0);
  });
});

describe("findAuthorizedVncRefreshTarget", () => {
  const taskRunId = "run-1";
  const userId = "user-1";
  const teamUuid = "123e4567-e89b-12d3-a456-426614174000";

  function makeDeps(overrides: Partial<{
    getUserSubject: () => Promise<string | null>;
    findTeamIdBySlug: (slug: string) => Promise<string | null>;
    hasTeamMembership: (teamId: string, uid: string) => Promise<boolean>;
    getRunById: (id: string) => Promise<VncRunLike | null>;
    hasServerContainerOwnership: (teamId: string, containerName: string) => Promise<boolean>;
  }> = {}) {
    const calls: string[] = [];
    const getUserSubject = overrides.getUserSubject ?? (async () => userId);
    const findTeamIdBySlug = overrides.findTeamIdBySlug ?? (async () => teamUuid);
    const hasTeamMembership = overrides.hasTeamMembership ?? (async () => true);
    const getRunById = overrides.getRunById ?? (async () => ({ ...run, teamId: teamUuid }));
    const hasServerContainerOwnership =
      overrides.hasServerContainerOwnership ?? (async () => true);
    return {
      calls,
      deps: {
        getUserSubject: async () => {
          calls.push("identity");
          return getUserSubject();
        },
        findTeamIdBySlug: async (slug: string) => {
          calls.push("slug");
          return findTeamIdBySlug(slug);
        },
        hasTeamMembership: async (teamId: string, uid: string) => {
          calls.push("membership");
          return hasTeamMembership(teamId, uid);
        },
        getRunById: async (id: string) => {
          calls.push("run");
          return getRunById(id);
        },
        hasServerContainerOwnership: async (teamId: string, containerName: string) => {
          calls.push("ownership");
          return hasServerContainerOwnership(teamId, containerName);
        },
      },
    };
  }

  it("returns null when unauthenticated without touching DB lookups", async () => {
    const { calls, deps } = makeDeps({ getUserSubject: async () => null });
    expect(await findAuthorizedVncRefreshTarget(deps, { teamSlugOrId: "acme", taskRunId }))
      .toBeNull();
    expect(calls).toEqual(["identity"]);
  });

  it("returns null when the user is not a team member and never loads the run", async () => {
    const { calls, deps } = makeDeps({ hasTeamMembership: async () => false });
    expect(await findAuthorizedVncRefreshTarget(deps, { teamSlugOrId: "acme", taskRunId }))
      .toBeNull();
    expect(calls).toEqual(["identity", "slug", "membership"]);
  });

  it("checks membership directly on UUID teamSlugOrId without slug lookup", async () => {
    const { deps } = makeDeps();
    const result = await findAuthorizedVncRefreshTarget(
      deps,
      { teamSlugOrId: teamUuid, taskRunId },
    );
    expect(result).toEqual({
      taskRunId: "run-1",
      taskId: "task-1",
      teamId: teamUuid,
      containerName: "pvelxc-123",
      vncUrl: oldUrl,
    });
  });

  it("falls back to legacy teamId string when slug lookup misses", async () => {
    const legacyRun = { ...run, teamId: "legacy-team" };
    const { deps } = makeDeps({
      findTeamIdBySlug: async () => null,
      getRunById: async () => legacyRun,
      hasTeamMembership: async (tid, uid) => tid === "legacy-team" && uid === userId,
    });
    expect(await findAuthorizedVncRefreshTarget(deps, { teamSlugOrId: "legacy-team", taskRunId }))
      .toMatchObject({ teamId: "legacy-team", taskRunId: "run-1" });
  });

  const targetNullCases: Array<[string, VncRunLike | null]> = [
    ["run from another team", { ...run, teamId: "team-other" }],
    ["run without vscode", { ...run, vscode: undefined }],
    ["non-pve-lxc provider", { ...run, teamId: teamUuid, vscode: { ...run.vscode, provider: "morph" } }],
    ["missing containerName", { ...run, teamId: teamUuid, vscode: { ...run.vscode, containerName: undefined } }],
    ["empty containerName", { ...run, teamId: teamUuid, vscode: { ...run.vscode, containerName: " " } }],
    ["null run", null],
  ];

  it.each(targetNullCases)("returns null for %s", async (_label, candidate) => {
    const { deps } = makeDeps({ getRunById: async () => candidate });
    expect(await findAuthorizedVncRefreshTarget(
      deps,
      { teamSlugOrId: teamUuid, taskRunId },
    )).toBeNull();
  });

  it("refuses a forged run containerName when server container ownership belongs to another team", async () => {
    const foreignContainer = "pvelxc-foreign";
    const forgedRun = {
      ...run,
      teamId: teamUuid,
      vscode: {
        ...run.vscode,
        containerName: foreignContainer,
        vncUrl: `https://port-39380-${foreignContainer}.example.test/?tkn=guessed`,
      },
    };
    let ownershipArgs: [string, string] | null = null;
    const { deps } = makeDeps({
      getRunById: async () => forgedRun,
      hasServerContainerOwnership: async (teamId, containerName) => {
        ownershipArgs = [teamId, containerName];
        return false;
      },
    });
    expect(await findAuthorizedVncRefreshTarget(
      deps,
      { teamSlugOrId: teamUuid, taskRunId },
    )).toBeNull();
    expect(ownershipArgs).toEqual([teamUuid, foreignContainer]);
  });

  it("skips ownership lookup when run binding fields are invalid", async () => {
    const { deps, calls } = makeDeps({
      getRunById: async () => ({
        ...run,
        teamId: teamUuid,
        vscode: { ...run.vscode, containerName: " pvelxc-123 " },
      }),
    });
    expect(await findAuthorizedVncRefreshTarget(
      deps,
      { teamSlugOrId: teamUuid, taskRunId },
    )).toBeNull();
    expect(calls).toEqual(["identity", "membership", "run"]);
  });

  it("records ownership lookup after run load for authorized targets", async () => {
    const { deps, calls } = makeDeps();
    await findAuthorizedVncRefreshTarget(
      deps,
      { teamSlugOrId: teamUuid, taskRunId },
    );
    expect(calls).toEqual(["identity", "membership", "run", "ownership"]);
  });
});

describe("hasTrustedContainerOwnership", () => {
  it("returns false for empty or unowned-only rows", () => {
    expect(hasTrustedContainerOwnership([], "team-1")).toBe(false);
    expect(hasTrustedContainerOwnership(
      [{ provider: "pve-lxc", teamId: undefined }],
      "team-1",
    )).toBe(false);
  });

  it("returns true for an active pve-lxc row owned by the team", () => {
    expect(hasTrustedContainerOwnership(
      [{ provider: "pve-lxc", teamId: "team-1", stoppedAt: undefined }],
      "team-1",
    )).toBe(true);
  });

  it("ignores unowned rows when an active owned row matches", () => {
    expect(hasTrustedContainerOwnership(
      [
        { provider: "pve-lxc", teamId: undefined },
        { provider: "pve-lxc", teamId: "team-1" },
      ],
      "team-1",
    )).toBe(true);
  });

  it("fails closed on any conflicting teamId claim", () => {
    expect(hasTrustedContainerOwnership(
      [
        { provider: "pve-lxc", teamId: "team-1" },
        { provider: "pve-lxc", teamId: "team-2" },
      ],
      "team-1",
    )).toBe(false);
  });

  it("requires matching provider and non-stopped activity", () => {
    expect(hasTrustedContainerOwnership(
      [{ provider: "morph", teamId: "team-1" }],
      "team-1",
    )).toBe(false);
    expect(hasTrustedContainerOwnership(
      [{ provider: "pve-lxc", teamId: "team-1", stoppedAt: 12345 }],
      "team-1",
    )).toBe(false);
  });
});

describe("runTaskRunVncReconciliation", () => {
  const target: {
    taskRunId: string;
    taskId: string;
    teamId: string;
    containerName: string;
    vncUrl: string | null;
  } = {
    taskRunId: "run-1",
    taskId: "task-1",
    teamId: "team-1",
    containerName: "pvelxc-123",
    vncUrl: viewerOldUrl,
  };

  function makeReconcileDeps(overrides: Partial<VncReconcileDeps> = {}) {
    const repairs: Array<{
      candidate: { taskRunId: string; taskId: string; teamId: string; vncUrl: string | null };
      previousVncUrl: string;
      replacementVncUrl: string;
    }> = [];
    const logs: string[] = [];
    let containerLoads = 0;

    const defaultVncOrigin: string | null = baseOrigin;
    const loadContainerAuth = overrides.loadContainerAuth ?? (async () => ({
      status: "ready" as const,
      token: "secret-live-token-999",
      vncOrigin: defaultVncOrigin,
    }));
    const applyRepair = overrides.applyRepair ?? (async () => "update" as const);

    const deps: VncReconcileDeps = {
      getUserSubject: overrides.getUserSubject ?? (async () => "user-1"),
      loadAuthorizedTarget: overrides.loadAuthorizedTarget ?? (async () => target),
      loadContainerAuth: async (containerName: string) => {
        containerLoads += 1;
        return loadContainerAuth(containerName);
      },
      listCandidates: overrides.listCandidates ?? (async () => [
        { taskRunId: "run-1", taskId: "task-1", teamId: "team-1", vncUrl: viewerOldUrl },
      ]),
      applyRepair: async (args) => {
        repairs.push({
          candidate: args.candidate,
          previousVncUrl: args.previousVncUrl,
          replacementVncUrl: args.replacementVncUrl,
        });
        return applyRepair(args);
      },
      log: (message: string) => {
        logs.push(message);
        overrides.log?.(message);
      },
    };

    return { deps, repairs, logs, getContainerLoads: () => containerLoads };
  }

  it("does not read container auth or write when caller is unauthenticated", async () => {
    const { deps, repairs, getContainerLoads } = makeReconcileDeps({
      getUserSubject: async () => null,
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(result).toEqual({ status: "not_authorized", updatedCount: 0, skippedCount: 0 });
    expect(getContainerLoads()).toBe(0);
    expect(repairs).toHaveLength(0);
  });

  it("does not read container auth or write when target is not authorized", async () => {
    const { deps, repairs, getContainerLoads } = makeReconcileDeps({
      loadAuthorizedTarget: async () => null,
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(result).toEqual({ status: "not_authorized", updatedCount: 0, skippedCount: 0 });
    expect(getContainerLoads()).toBe(0);
    expect(repairs).toHaveLength(0);
  });

  it("refuses forged containerName + vncUrl on own run before loadContainerAuth and any patch", async () => {
    const teamA = "123e4567-e89b-12d3-a456-426614174000";
    const foreignContainer = "pvelxc-team-b-container";
    const foreignOrigin = `https://port-39380-${foreignContainer}.example.test`;
    const forgedRun = {
      ...run,
      teamId: teamA,
      vscode: {
        ...run.vscode,
        containerName: foreignContainer,
        vncUrl: `${foreignOrigin}/?tkn=forged`,
      },
    };
    const { deps, repairs, getContainerLoads } = makeReconcileDeps({
      loadAuthorizedTarget: () =>
        findAuthorizedVncRefreshTarget(
          {
            getUserSubject: async () => "user-1",
            findTeamIdBySlug: async () => teamA,
            hasTeamMembership: async (tid) => tid === teamA,
            getRunById: async () => forgedRun,
            hasServerContainerOwnership: async (ownerTeamId, containerName) =>
              ownerTeamId === teamA && containerName === "pvelxc-123",
          },
          { teamSlugOrId: teamA, taskRunId: "run-1" },
        ),
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: teamA,
      taskRunId: "run-1",
    });
    expect(result).toEqual({
      status: "not_authorized",
      updatedCount: 0,
      skippedCount: 0,
    });
    expect(getContainerLoads()).toBe(0);
    expect(repairs).toHaveLength(0);
  });

  it("caps total patched candidates to VNC_REPAIR_CANDIDATE_LIMIT including target", async () => {
    const listed = Array.from({ length: 60 }, (_v, i) => ({
      taskRunId: i === 0 ? "run-1" : `run-${i + 1}`,
      taskId: "task-1",
      teamId: "team-1",
      vncUrl: viewerOldUrl,
    }));
    const { deps, repairs } = makeReconcileDeps({
      listCandidates: async () => listed,
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(repairs.length).toBeLessThanOrEqual(VNC_REPAIR_CANDIDATE_LIMIT);
    expect(repairs.length).toBe(VNC_REPAIR_CANDIDATE_LIMIT);
    expect(repairs.some((r) => r.candidate.taskRunId === "run-1")).toBe(true);
    expect(result.updatedCount).toBe(VNC_REPAIR_CANDIDATE_LIMIT);
  });

  it("never writes a candidate from another team", async () => {
    const { deps, repairs } = makeReconcileDeps({
      listCandidates: async () => [
        { taskRunId: "run-1", taskId: "task-1", teamId: "team-1", vncUrl: viewerOldUrl },
        { taskRunId: "run-other", taskId: "task-9", teamId: "team-2", vncUrl: viewerOldUrl },
      ],
    });
    await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(repairs.map((r) => r.candidate.taskRunId)).toEqual(["run-1"]);
  });

  it("fails closed with secret-safe logs when token read fails", async () => {
    const secretToken = "secret-live-token-999";
    const { deps, repairs, logs } = makeReconcileDeps({
      loadContainerAuth: async () => ({ status: "unavailable" as const }),
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(result).toEqual({ status: "unavailable", updatedCount: 0, skippedCount: 0 });
    expect(repairs).toHaveLength(0);
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(secretToken);
      expect(line).not.toContain("tkn=");
      expect(line).not.toContain("http");
    }
  });

  it("returns unavailable when container token is empty or whitespace", async () => {
    const { deps, repairs } = makeReconcileDeps({
      loadContainerAuth: async () => ({ status: "ready" as const, token: "   ", vncOrigin: baseOrigin }),
    });
    expect(await runTaskRunVncReconciliation(deps, { teamSlugOrId: "acme", taskRunId: "run-1" }))
      .toEqual({ status: "unavailable", updatedCount: 0, skippedCount: 0 });
    expect(repairs).toHaveLength(0);
  });

  it("updates the target run even when listCandidates misses it and never logs tokens", async () => {
    const freshToken = "secret-live-token-999";
    const { deps, repairs, logs } = makeReconcileDeps({
      listCandidates: async () => [],
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(result.status).toBe("updated");
    expect(result.updatedCount).toBe(1);
    expect(repairs).toHaveLength(1);
    expect(repairs[0]?.candidate.taskRunId).toBe("run-1");
    expect(repairs[0]?.previousVncUrl).toBe(viewerOldUrl);
    expect(repairs[0]?.replacementVncUrl).toBe(applyVncTokenToUrl(viewerOldUrl, freshToken));
    for (const line of logs) {
      expect(line).not.toContain(freshToken);
      expect(line).not.toContain("tkn=");
    }
  });

  it("reports unchanged without calling repair when token already current", async () => {
    const alreadyCurrentUrl = applyVncTokenToUrl(viewerOldUrl, "secret-live-token-999") ?? "";
    const { deps, repairs } = makeReconcileDeps({
      loadAuthorizedTarget: async () => ({ ...target, vncUrl: alreadyCurrentUrl }),
      listCandidates: async () => [
        { taskRunId: "run-1", taskId: "task-1", teamId: "team-1", vncUrl: alreadyCurrentUrl },
      ],
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(repairs).toHaveLength(0);
    expect(result).toEqual({ status: "unchanged", updatedCount: 0, skippedCount: 0 });
  });

  it("deduplicates target and listCandidates rows by taskRunId", async () => {
    const { deps, repairs } = makeReconcileDeps({
      listCandidates: async () => [
        { taskRunId: "run-1", taskId: "task-1", teamId: "team-1", vncUrl: viewerOldUrl },
        { taskRunId: "run-1", taskId: "task-1", teamId: "team-1", vncUrl: viewerOldUrl },
      ],
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(repairs).toHaveLength(1);
    expect(result).toEqual({ status: "updated", updatedCount: 1, skippedCount: 0 });
  });

  it("prefers fresh listCandidates row over stale target snapshot for CAS", async () => {
    const newerStoredUrl = `${baseOrigin}/vnc.html?tkn=concurrent-token&path=websockify`;
    const { deps, repairs } = makeReconcileDeps({
      listCandidates: async () => [
        { taskRunId: "run-1", taskId: "task-1", teamId: "team-1", vncUrl: newerStoredUrl },
      ],
    });
    await runTaskRunVncReconciliation(deps, { teamSlugOrId: "acme", taskRunId: "run-1" });
    expect(repairs).toHaveLength(1);
    expect(repairs[0]?.previousVncUrl).toBe(newerStoredUrl);
  });

  it("treats CAS conflict from concurrent edits as conflict without retrying blindly", async () => {
    const { deps, repairs } = makeReconcileDeps({
      applyRepair: async () => "conflict" as const,
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(repairs).toHaveLength(1);
    expect(result).toEqual({ status: "conflict", updatedCount: 0, skippedCount: 1 });
  });

  it("skips runs whose URL fails closed (invalid or reassigned origin) and still updates healthy runs", async () => {
    const { deps, repairs } = makeReconcileDeps({
      listCandidates: async () => [
        { taskRunId: "run-bad", taskId: "task-1", teamId: "team-1", vncUrl: `${oldUrl}&token=alias` },
        {
          taskRunId: "run-other-origin",
          taskId: "task-1",
          teamId: "team-1",
          vncUrl: "https://other-host.example.test/vnc.html?tkn=old",
        },
        { taskRunId: "run-1", taskId: "task-1", teamId: "team-1", vncUrl: oldUrl },
      ],
    });
    const result = await runTaskRunVncReconciliation(deps, {
      teamSlugOrId: "acme",
      taskRunId: "run-1",
    });
    expect(repairs.map((r) => r.candidate.taskRunId)).toEqual(["run-1"]);
    expect(result.updatedCount).toBe(1);
    expect(result.skippedCount).toBe(2);
    expect(result.status).toBe("updated");
  });

  it("returns conflict when every candidate failed binding or CAS conflict", async () => {
    const mismatchedUrl = "https://other-host.example.test/?tkn=x";
    const { deps } = makeReconcileDeps({
      loadAuthorizedTarget: async () => ({ ...target, vncUrl: mismatchedUrl }),
      listCandidates: async () => [
        { taskRunId: "run-1", taskId: "task-1", teamId: "team-1", vncUrl: mismatchedUrl },
      ],
    });
    expect(await runTaskRunVncReconciliation(deps, { teamSlugOrId: "acme", taskRunId: "run-1" }))
      .toEqual({ status: "conflict", updatedCount: 0, skippedCount: 1 });
  });
});

describe("buildVncUrlRestore", () => {
  const restoreExpected: VncUrlRestoreExpected = {
    taskRunId: "run-1",
    taskId: "task-1",
    teamId: "team-1",
    containerName: "pvelxc-123",
    currentVncUrl: newUrl,
    restoreVncUrl: oldUrl,
  };

  it("restores exact prior URL bytes while preserving latest sibling vscode metadata", () => {
    const currentRun = {
      ...makeRunWithVncUrl(newUrl),
      vscode: {
        ...makeRunWithVncUrl(newUrl).vscode,
        statusMessage: "Changed after repair",
        keepAlive: false,
      },
    };
    const result = buildVncUrlRestore(currentRun, restoreExpected);
    expect(result).toEqual({
      status: "update",
      vscode: { ...currentRun.vscode, vncUrl: oldUrl },
    });
  });

  it("restores an original URL without outer tkn or nested token", () => {
    const tokenlessOld = `${baseOrigin}/?autoconnect=1&resize=scale`;
    const tokenizedCurrent = applyVncTokenToUrl(tokenlessOld, "fresh-token-123");
    expect(tokenizedCurrent).not.toBeNull();
    if (tokenizedCurrent === null) throw new Error("expected tokenized url");
    const result = buildVncUrlRestore(makeRunWithVncUrl(tokenizedCurrent), {
      ...restoreExpected,
      currentVncUrl: tokenizedCurrent,
      restoreVncUrl: tokenlessOld,
    });
    expect(result).toEqual({
      status: "update",
      vscode: expect.objectContaining({ vncUrl: tokenlessOld }),
    });
  });

  it("restores an original path=websockify without nested tkn from a synced viewer URL", () => {
    const tokenlessPathOld = `${baseOrigin}/vnc.html?autoconnect=1&path=websockify`;
    const tokenizedCurrent = applyVncTokenToUrl(tokenlessPathOld, "fresh-token-123");
    expect(tokenizedCurrent).not.toBeNull();
    if (tokenizedCurrent === null) throw new Error("expected tokenized url");
    const result = buildVncUrlRestore(makeRunWithVncUrl(tokenizedCurrent), {
      ...restoreExpected,
      currentVncUrl: tokenizedCurrent,
      restoreVncUrl: tokenlessPathOld,
    });
    expect(result.status).toBe("update");
    if (result.status !== "update") throw new Error("expected update");
    expect(result.vscode.vncUrl).toBe(tokenlessPathOld);
  });

  it("returns unchanged when current URL already equals restore URL", () => {
    expect(
      buildVncUrlRestore(makeRunWithVncUrl(oldUrl), restoreExpected),
    ).toEqual({ status: "unchanged" });
  });

  it("returns conflict when current URL matches neither currentVncUrl nor restoreVncUrl", () => {
    expect(
      buildVncUrlRestore(
        makeRunWithVncUrl(`${baseOrigin}/?tkn=third-party-write`),
        restoreExpected,
      ),
    ).toEqual({ status: "conflict" });
  });

  it("returns conflict when current vncUrl is missing", () => {
    const noVncUrl = {
      ...run,
      vscode: { ...run.vscode, vncUrl: undefined },
    };
    expect(buildVncUrlRestore(noVncUrl, restoreExpected)).toEqual({
      status: "conflict",
    });
  });

  it.each([
    ["null run", null],
    ["taskRunId mismatch", { ...makeRunWithVncUrl(newUrl), _id: "other-run" }],
    ["taskId mismatch", { ...makeRunWithVncUrl(newUrl), taskId: "other-task" }],
    ["teamId mismatch", { ...makeRunWithVncUrl(newUrl), teamId: "other-team" }],
    [
      "non pve-lxc provider",
      { ...makeRunWithVncUrl(newUrl), vscode: { ...run.vscode, provider: "morph", vncUrl: newUrl } },
    ],
    [
      "container mismatch",
      { ...makeRunWithVncUrl(newUrl), vscode: { ...run.vscode, containerName: "pvelxc-other", vncUrl: newUrl } },
    ],
    [
      "missing vscode",
      { _id: "run-1", taskId: "task-1", teamId: "team-1", vscode: undefined },
    ],
  ])("returns conflict on binding mismatch: %s", (_label, candidate) => {
    expect(buildVncUrlRestore(candidate, restoreExpected)).toEqual({
      status: "conflict",
    });
  });

  it.each([
    ["different host", "https://port-39380-other.example.test/?tkn=old-token"],
    ["different protocol", "http://port-39380-pvelxc-123.example.test/?tkn=old-token"],
    ["different port", "https://port-39380-pvelxc-123.example.test:8443/?tkn=old-token"],
    ["different pathname", `${baseOrigin}/vnc.html?tkn=old-token`],
    ["different non-token value", `${baseOrigin}/?tkn=old-token&autoconnect=0`],
  ])("returns invalid_url on routing change: %s", (_label, restoreUrl) => {
    const cur = `${baseOrigin}/?tkn=new-token&autoconnect=1`;
    expect(
      buildVncUrlRestore(makeRunWithVncUrl(cur), {
        ...restoreExpected,
        currentVncUrl: cur,
        restoreVncUrl: restoreUrl,
      }),
    ).toEqual({ status: "invalid_url" });
  });

  it("returns invalid_url when non-token query parameter order differs", () => {
    const cur = `${baseOrigin}/?a=1&b=2&tkn=new-token`;
    const restore = `${baseOrigin}/?b=2&a=1&tkn=old-token`;
    expect(
      buildVncUrlRestore(makeRunWithVncUrl(cur), {
        ...restoreExpected,
        currentVncUrl: cur,
        restoreVncUrl: restore,
      }),
    ).toEqual({ status: "invalid_url" });
  });

  it("returns invalid_url when path parameter presence differs", () => {
    expect(
      buildVncUrlRestore(makeRunWithVncUrl(viewerNewUrl), {
        ...restoreExpected,
        currentVncUrl: viewerNewUrl,
        restoreVncUrl: oldUrl,
      }),
    ).toEqual({ status: "invalid_url" });
  });

  it("returns invalid_url when nested path non-token params differ", () => {
    const cur = `${baseOrigin}/?tkn=new&path=websockify%3Ftkn%3Dnew%26foo%3D1`;
    const restore = `${baseOrigin}/?tkn=old&path=websockify%3Ftkn%3Dold%26foo%3D2`;
    expect(
      buildVncUrlRestore(makeRunWithVncUrl(cur), {
        ...restoreExpected,
        currentVncUrl: cur,
        restoreVncUrl: restore,
      }),
    ).toEqual({ status: "invalid_url" });
  });

  it.each([
    ["duplicate outer tkn", `${baseOrigin}/?tkn=a&tkn=b`],
    ["empty outer tkn", `${baseOrigin}/?tkn=`],
    ["ambiguous token param", `${baseOrigin}/?tkn=old-token&token=x`],
    ["ambiguous auth param", `${baseOrigin}/?tkn=old-token&auth=x`],
    ["url credentials", `https://user:pass@port-39380-pvelxc-123.example.test/?tkn=old-token`],
    ["url hash", `${baseOrigin}/?tkn=old-token#frag`],
    ["non-http scheme", "ws://port-39380-pvelxc-123.example.test/?tkn=old-token"],
    ["unparseable url", "not a url"],
    ["protocol-relative nested path", `${baseOrigin}/?tkn=new-token&path=${encodeURIComponent("//evil.example.test/websockify?tkn=x")}`],
    ["non-websockify nested path", `${baseOrigin}/?tkn=new-token&path=${encodeURIComponent("/admin?tkn=x")}`],
  ])("returns invalid_url on malformed restoreVncUrl: %s", (_label, badRestore) => {
    const cur = `${baseOrigin}/?tkn=new-token`;
    expect(
      buildVncUrlRestore(makeRunWithVncUrl(cur), {
        ...restoreExpected,
        currentVncUrl: cur,
        restoreVncUrl: badRestore,
      }),
    ).toEqual({ status: "invalid_url" });
  });

  it("returns conflict when malformed currentVncUrl expectation differs from stored bytes", () => {
    const cur = `${baseOrigin}/?tkn=new-token`;
    expect(
      buildVncUrlRestore(makeRunWithVncUrl(cur), {
        ...restoreExpected,
        currentVncUrl: "not-a-valid-url",
        restoreVncUrl: oldUrl,
      }),
    ).toEqual({ status: "conflict" });
  });

  it("returns invalid_url when exact-matching stored current URL is malformed", () => {
    expect(
      buildVncUrlRestore(makeRunWithVncUrl("not-a-valid-url"), {
        ...restoreExpected,
        currentVncUrl: "not-a-valid-url",
        restoreVncUrl: oldUrl,
      }),
    ).toEqual({ status: "invalid_url" });
  });

  it.each([
    `${baseOrigin}/?tkn=old-token`,
    `${baseOrigin}/vnc.html?tkn=old-token&autoconnect=1&path=websockify%3Ftkn%3Dold-token`,
    `${baseOrigin}/?autoconnect=1&resize=scale`,
    `${baseOrigin}/vnc.html?autoconnect=1&path=websockify`,
    `${baseOrigin}/`,
  ])("round-trips repair then restore to exact original bytes for %s", (originalUrl) => {
    const refreshed = applyVncTokenToUrl(originalUrl, "fresh-token-123");
    expect(refreshed).not.toBeNull();
    if (refreshed === null) throw new Error("expected refreshed url");
    const afterRepair = makeRunWithVncUrl(refreshed);
    const restored = buildVncUrlRestore(afterRepair, {
      ...restoreExpected,
      currentVncUrl: refreshed,
      restoreVncUrl: originalUrl,
    });
    expect(restored.status).toBe("update");
    if (restored.status !== "update") throw new Error("expected update");
    expect(restored.vscode.vncUrl).toBe(originalUrl);
  });
});

describe("executeVncUrlRestore", () => {
  const restoreExpected: VncUrlRestoreExpected = {
    taskRunId: "run-1",
    taskId: "task-1",
    teamId: "team-1",
    containerName: "pvelxc-123",
    currentVncUrl: newUrl,
    restoreVncUrl: oldUrl,
  };

  it("patches only vscode and updatedAt on update", async () => {
    const patches: Array<{ vscode: unknown; updatedAt: number }> = [];
    const status = await executeVncUrlRestore(
      {
        getRun: async () => makeRunWithVncUrl(newUrl),
        patchVscode: async (vscode, updatedAt) => {
          patches.push({ vscode, updatedAt });
        },
      },
      restoreExpected,
      654321,
    );
    expect(status).toBe("update");
    expect(patches).toEqual([
      { vscode: { ...run.vscode, vncUrl: oldUrl }, updatedAt: 654321 },
    ]);
  });

  it.each([
    ["conflict", makeRunWithVncUrl(`${baseOrigin}/?tkn=other`), restoreExpected],
    [
      "invalid_url",
      makeRunWithVncUrl(newUrl),
      { ...restoreExpected, restoreVncUrl: `${baseOrigin}/?tkn=old-token&extra=1` },
    ],
    ["unchanged", makeRunWithVncUrl(oldUrl), restoreExpected],
  ])("never patches on %s", async (expectedStatus, currentRun, exp) => {
    let patchCount = 0;
    const status = await executeVncUrlRestore(
      {
        getRun: async () => currentRun,
        patchVscode: async () => {
          patchCount += 1;
        },
      },
      exp,
      999,
    );
    expect(status).toBe(expectedStatus);
    expect(patchCount).toBe(0);
  });
});
