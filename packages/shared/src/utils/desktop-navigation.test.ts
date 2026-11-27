import { describe, it, expect } from "vitest";
import { createRelayProjectRef, relayProjectRouteSegment } from "../ids/index.js";
import {
  desktopNavigationHref,
  desktopNavigationPath,
  parseDesktopNavigation,
  projectOpenTarget,
} from "./desktop-navigation.js";

describe("App navigation", () => {
  const project = createRelayProjectRef();
  const relayOrigin = "https://tenso.work";
  const next = `/projects/${relayProjectRouteSegment(project)}/artifacts?result=run_result_example&file=outputs%2Freport.md`;
  it("round trips creation and a selected artifact without transferring authority", () => {
    for (const navigation of [
      { kind: "create" as const, relayOrigin },
      { kind: "project" as const, relayOrigin, project, next },
    ]) {
      const href = desktopNavigationHref(navigation);
      const parameters = href
        .split("?")[1]!
        .split("&")
        .map(
          (pair) =>
            pair.split("=").map((value) => decodeURIComponent(value.replace(/\+/g, " "))) as [
              string,
              string,
            ],
        );
      expect(parseDesktopNavigation(parameters)).toEqual(navigation);
      expect(desktopNavigationPath(navigation)).toMatch(/^\/projects\?/);
      expect(href).not.toMatch(/token|secret|continuation/);
    }
  });
  it("rejects mixed commands, duplicate keys, arbitrary origins and destinations", () => {
    const valid: [string, string][] = [
      ["relay", relayOrigin],
      ["open", project],
      ["next", next],
    ];
    for (const [key, value] of [
      ["relay", "https://evil.test/path"],
      ["relay", "http://evil.test"],
      ["relay", "https://user:pass@tenso.work"],
      ["next", "https://evil.test"],
      ["next", "//evil.test"],
      ["next", `/projects/${relayProjectRouteSegment(createRelayProjectRef())}/settings`],
      ["next", next + "&submit=1"],
      ["next", next + "#token"],
      ["action", "create"],
      ["token", "secret"],
      ["open", "bad-id"],
    ]) {
      const parameters: [string, string][] = [
        ...valid.filter(([name]) => name !== key),
        [key!, value!],
      ];
      expect(parseDesktopNavigation(parameters), `${key}=${value}`).toBeNull();
    }
    const duplicate: [string, string][] = [...valid, ["open", project]];
    expect(parseDesktopNavigation(duplicate)).toBeNull();
  });
  it("keeps known pages and only their display context", () => {
    expect(projectOpenTarget(project, next + "&token=secret")).toBe(next);
    expect(projectOpenTarget(project, `/projects/${project}/../../account`)).toBeNull();
    expect(projectOpenTarget(project, `/projects/${project}/host/api/v1/tasks`)).toBeNull();
  });
});
