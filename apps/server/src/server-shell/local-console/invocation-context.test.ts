import { delimiter } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createLocalConsoleOperationEnvironment,
  createLocalConsoleServiceEnvironment,
} from "./invocation-context.js";

describe("Local Console service environment", () => {
  it("keeps the executable path needed by package installation without inheriting secrets", () => {
    expect(
      createLocalConsoleServiceEnvironment({
        env: {
          HOME: "/Users/test",
          PATH: "/opt/node/bin:/usr/bin:/bin",
          OPENAI_API_KEY: "secret",
          TUTTI_RELAY_URL: "https://relay.example.test",
        },
        tuttiHome: "/Users/test/.tutti",
        runtimeExecutablePath: "/opt/node/bin/node",
      }),
    ).toEqual({
      HOME: "/Users/test",
      PATH: "/opt/node/bin:/usr/bin:/bin",
      TUTTI_HOME: "/Users/test/.tutti",
    });
  });

  it("preserves the active Node directory when a Desktop invocation has a minimal PATH", () => {
    const environment = createLocalConsoleOperationEnvironment({
      serviceEnvironment: {
        HOME: "/Users/test",
        PATH: ["/opt/node/bin", "/usr/local/bin", "/usr/bin"].join(delimiter),
      },
      invocationEnvironment: {
        LANG: "en_US.UTF-8",
        PATH: ["/usr/bin", "/bin"].join(delimiter),
      },
      tuttiHome: "/Users/test/.tutti",
      runtimeExecutablePath: "/opt/node/bin/node",
    });

    expect(environment.PATH).toBe(
      ["/opt/node/bin", "/usr/bin", "/bin", "/usr/local/bin"].join(delimiter),
    );
    expect(environment.LANG).toBe("en_US.UTF-8");
    expect(environment.TUTTI_HOME).toBe("/Users/test/.tutti");
  });
});
