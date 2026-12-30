import { describe, expect, test } from "vitest";

import { reconcileTaskRunVncToken, vncOriginOf, vncUrlWithToken } from "./pve_lxc_actions";

describe("vncOriginOf", () => {
  test("extracts scheme, host and port without credentials or query tokens", () => {
    expect(vncOriginOf("https://port-39380-pvelxc-abc.example.com/vnc.html?tkn=secret")).toBe(
      "https://port-39380-pvelxc-abc.example.com"
    );
    expect(vncOriginOf("http://10.0.0.5:39380/?tkn=secret")).toBe("http://10.0.0.5:39380");
  });

  test("returns null for missing, invalid, or non-network URLs", () => {
    expect(vncOriginOf(undefined)).toBeNull();
    expect(vncOriginOf("")).toBeNull();
    expect(vncOriginOf("not-a-url")).toBeNull();
    expect(vncOriginOf("data:text/plain,hello")).toBeNull();
  });
});

describe("reconcileTaskRunVncToken registration", () => {
  test("exports a Convex action with explicit args and returns validators", () => {
    expect(typeof reconcileTaskRunVncToken).toBe("function");
    expect("exportArgs" in reconcileTaskRunVncToken).toBe(true);
    expect("exportReturns" in reconcileTaskRunVncToken).toBe(true);
  });
});

describe("vncUrlWithToken", () => {
  test("adds the VNC token query parameter to a base URL", () => {
    expect(vncUrlWithToken("https://port-39380-pvelxc-abc.example.com", "token-123")).toBe(
      "https://port-39380-pvelxc-abc.example.com/?tkn=token-123"
    );
  });

  test("preserves path and unrelated query parameters", () => {
    expect(
      vncUrlWithToken(
        "https://port-39380-pvelxc-abc.example.com/vnc.html?autoconnect=1&resize=scale",
        "token-123"
      )
    ).toBe(
      "https://port-39380-pvelxc-abc.example.com/vnc.html?autoconnect=1&resize=scale&tkn=token-123"
    );
  });

  test("replaces a stale token", () => {
    expect(
      vncUrlWithToken(
        "https://port-39380-pvelxc-abc.example.com/vnc.html?tkn=old-token&autoconnect=1",
        "new-token"
      )
    ).toBe(
      "https://port-39380-pvelxc-abc.example.com/vnc.html?tkn=new-token&autoconnect=1"
    );
  });

  test("returns the original URL when no token is available", () => {
    expect(vncUrlWithToken("https://port-39380-pvelxc-abc.example.com", null)).toBe(
      "https://port-39380-pvelxc-abc.example.com"
    );
  });

  test("returns undefined when no VNC URL is available", () => {
    expect(vncUrlWithToken(undefined, "token-123")).toBeUndefined();
  });

  test("updates nested path tkn alongside outer tkn on viewer URLs", () => {
    const input =
      "https://port-39380-pvelxc-abc.example.com/vnc.html?tkn=old-token&autoconnect=1&resize=scale" +
      "&path=websockify%3Ftkn%3Dold-token";
    expect(vncUrlWithToken(input, "new-token")).toBe(
      "https://port-39380-pvelxc-abc.example.com/vnc.html?tkn=new-token&autoconnect=1&resize=scale" +
        "&path=websockify%3Ftkn%3Dnew-token"
    );
  });

  test("adds nested path tkn when path has no query yet", () => {
    expect(
      vncUrlWithToken(
        "https://port-39380-pvelxc-abc.example.com/vnc.html?path=websockify",
        "token-123"
      )
    ).toBe(
      "https://port-39380-pvelxc-abc.example.com/vnc.html?path=websockify%3Ftkn%3Dtoken-123&tkn=token-123"
    );
  });

  test("returns original URL instead of throwing on invalid URL input", () => {
    expect(vncUrlWithToken("not-a-url", "token-123")).toBe("not-a-url");
  });
});
