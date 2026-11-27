// Isolated WebKit authority/lifecycle check; no production login, files or model access.
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zhHans } from "../../packages/shared/src/i18n/zh-Hans.ts";

const directory = mkdtempSync(join(tmpdir(), "tenso-webview-"));
const targetFileIndex = process.argv.indexOf("--download-target-file");
const resultDownloadTarget =
  targetFileIndex >= 0
    ? JSON.parse(readFileSync(process.argv[targetFileIndex + 1], "utf8")).url
    : undefined;
const trusted = createServer((req, res) => {
  if (
    resultDownloadTarget &&
    req.url?.startsWith("/projects/relay_prj_fixture/host/api/v1/artifacts/results/download/file?")
  )
    return res
      .writeHead(302, {
        location: resultDownloadTarget,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      })
      .end();
  if (req.url?.startsWith("/projects/relay_prj_fixture/host/api/v1/artifacts/results/file?"))
    return res
      .writeHead(200, {
        "content-type": "text/plain",
        "content-disposition": "attachment; filename=report.txt",
      })
      .end("Completed checkpoint\n");
  return res
    .writeHead(200, { "content-type": "text/html" })
    .end("<!doctype html><title>Tenso test</title><h1>Native workspace</h1>");
});
const foreign = createServer((request, res) => {
  if (request.url?.startsWith("/local-console/bridge/v1/")) {
    if (process.argv.includes("--secure-loopback")) {
      if (request.headers.origin !== "https://tenso.work") return res.writeHead(403).end();
      return res.writeHead(200, { "content-type": "application/json" }).end('{"probe":true}');
    }
    if (request.headers.origin !== "http://127.0.0.1:" + trusted.address().port)
      return res.writeHead(403).end();
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const command = body ? JSON.parse(body) : {};
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(
          JSON.stringify(
            command.path === "/bootstrap"
              ? { default_projects_directory: directory }
              : command.path === "/projects"
                ? { projects: [{ project_id: "prj_fixture", workspace_path: directory }] }
                : {},
          ),
        );
    });
    return;
  }
  if (request.url === "/probe") {
    res.setHeader("access-control-allow-origin", "https://tenso.work");
    res.setHeader("access-control-allow-methods", "POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-allow-private-network", "true");
    return res.writeHead(request.method === "OPTIONS" ? 204 : 200).end();
  }
  res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><script>
(async()=>{for(const action of ['console_entry','quit_app','update_status','perform_update','dismiss_update','cancel_update']){try{await window.webkit.messageHandlers.tensoDesktop.postMessage({action});parent.postMessage('unexpected-access','*');return;}catch{}}parent.postMessage('native-denied','*');})();
</script>`);
});
try {
  await Promise.all(
    [trusted, foreign].map(
      (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)),
    ),
  );
  const contents = join(directory, "WebWorkspaceSmoke.app", "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(contents, "Resources"), { recursive: true });
  writeFileSync(join(contents, "Resources", "ui-zh-Hans.json"), JSON.stringify(zhHans));
  writeFileSync(
    join(contents, "Info.plist"),
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>work.tenso.language-smoke</string><key>CFBundleExecutable</key><string>WebWorkspaceSmoke</string></dict></plist>`,
  );
  const executable = join(contents, "MacOS", "WebWorkspaceSmoke");
  const compiled = spawnSync(
    "xcrun",
    [
      "swiftc",
      "-parse-as-library",
      "-target",
      `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos13.5`,
      "apps/desktop/Sources/Language.swift",
      "apps/desktop/Sources/WindowMenu.swift",
      "apps/desktop/Sources/WebPolicy.swift",
      "apps/desktop/Sources/ConsoleTransport.swift",
      "apps/desktop/Sources/WebWorkspace.swift",
      "apps/desktop/WebWorkspaceSmoke.swift",
      "-o",
      executable,
    ],
    { stdio: "inherit" },
  );
  if (compiled.status !== 0) throw new Error("WebKit smoke compilation failed");
  const secure = process.argv.includes("--secure-loopback");
  const child = spawn(
    executable,
    [
      secure ? "https://tenso.work" : `http://127.0.0.1:${trusted.address().port}`,
      `http://127.0.0.1:${foreign.address().port}`,
      ...(secure ? ["--secure-loopback"] : []),
      ...(process.argv.includes("--drag") ? ["--drag"] : []),
      ...(process.argv.includes("--quit") ? ["--quit"] : []),
      ...(resultDownloadTarget ? ["--r2-download"] : []),
    ],
    { stdio: "inherit" },
  );
  const code = await new Promise((resolve, reject) => {
    // Kill only this isolated child if WebKit hangs; never leave a Smoke window behind.
    const timeout = setTimeout(() => child.kill("SIGKILL"), 45_000);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      if (signal) reject(new Error(`WebKit smoke terminated: ${signal}`));
      else resolve(code);
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  if (code !== 0) throw new Error("WebKit smoke failed");
} finally {
  await Promise.all(
    [trusted, foreign].map((server) => new Promise((resolve) => server.close(resolve))),
  );
  rmSync(directory, { recursive: true, force: true });
}
