import { describe, expect, it } from "vitest";

import {
  parseTuttiDesktopUrl,
  TUTTI_DESKTOP_PROJECTS_URL,
  TuttiDesktopProtocolError,
} from "./protocol.js";

describe("Tenso desktop protocol", () => {
  it("accepts only the fixed projects destination", () => {
    expect(parseTuttiDesktopUrl(TUTTI_DESKTOP_PROJECTS_URL)).toEqual({ kind: "projects" });
    expect(parseTuttiDesktopUrl("tenso://projects/")).toEqual({ kind: "projects" });
  });

  it("accepts one strict Project Center continuation intent", () => {
    const continuation = "relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A";
    expect(
      parseTuttiDesktopUrl(
        `tenso://projects?continuation=${continuation}&completion_token=${"c".repeat(43)}&payload_key=${"k".repeat(43)}`,
      ),
    ).toEqual({
      kind: "projects-continuation",
      continuationRef: continuation,
      completionToken: "c".repeat(43),
      payloadKey: "k".repeat(43),
    });
  });

  it.each([
    "tutti://projects",
    `tutti://projects?continuation=relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A&completion_token=${"c".repeat(43)}&payload_key=${"k".repeat(43)}`,
    "https://projects",
    "tenso://project",
    "tenso://projects/new",
    "tenso://projects?open=one",
    `tenso://projects?continuation=relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A&completion_token=${"c".repeat(43)}`,
    `tenso://projects?continuation=relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A&completion_token=${"c".repeat(43)}&payload_key=${"k".repeat(43)}&return_to=https://example.test`,
    `tenso://projects?continuation=invalid&completion_token=${"c".repeat(43)}&payload_key=${"k".repeat(43)}`,
    "tenso://projects#token",
    "tenso://user@projects",
    "tenso://projects:4371",
    "tenso:///projects",
    "not a url",
  ])("rejects unsupported input %s", (value) => {
    expect(() => parseTuttiDesktopUrl(value)).toThrow(TuttiDesktopProtocolError);
  });
});

it("accepts strict App navigation but not navigation combined with a continuation", () => {
  expect(
    parseTuttiDesktopUrl("tenso://projects?relay=https%3A%2F%2Ftenso.work&action=create"),
  ).toEqual({
    kind: "projects-navigation",
    navigation: { kind: "create", relayOrigin: "https://tenso.work" },
  });
  for (const suffix of ["&action=create", "&completion_token=secret", "&next=//evil.test"]) {
    expect(() =>
      parseTuttiDesktopUrl(
        "tenso://projects?relay=https%3A%2F%2Ftenso.work&action=create" + suffix,
      ),
    ).toThrow(TuttiDesktopProtocolError);
  }
});
