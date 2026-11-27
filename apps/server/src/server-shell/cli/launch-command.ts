import { createInterface } from "node:readline/promises";
import { basename } from "node:path";

import {
  formatLaunchLifecycleResult,
  startLaunchProject,
  waitForForegroundHostShutdown,
} from "./host-lifecycle.js";
import { prepareLaunchProject, type LaunchPreparationResult } from "./launch.js";
import { spawnDetachedHost, waitForManagedHostReady } from "./managed-host.js";
import { resolveLaunchWorkspacePath } from "./project-resolver.js";
import { formatJoinLinkValidity, formatTerminalLink } from "./terminal-qr.js";
import { renderTuttiTerminalLogo } from "./terminal-logo.js";
import { runProviderSetupTui } from "./provider-tui.js";
import type { LaunchConfirmationRequest } from "./git-bootstrap.js";
import { LaunchError } from "./errors.js";
import type { FeishuSetupProjection } from "@tutti/shared/schemas/internal";

const CLEAR = "\u001B[2J\u001B[H";

export async function confirmFromTty(request: LaunchConfirmationRequest): Promise<boolean> {
  return await confirmTextFromTty(request.message);
}

export async function confirmTextFromTty(message: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return false;
  }

  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const answer = await readline.question(`${message}\n\nContinue? [y/N] `);
    return /^(y|yes)$/iu.test(answer.trim());
  } finally {
    readline.close();
  }
}

function formatProjectLabel(workspaceRoot: string, projectId: string): string {
  return basename(workspaceRoot) || projectId;
}

function visibleTerminalLength(line: string): number {
  let stripped = line;
  while (true) {
    const start = stripped.indexOf("\u001B]8;;");
    if (start < 0) {
      break;
    }

    const end = stripped.indexOf("\u001B\\", start);
    if (end < 0) {
      break;
    }

    stripped = `${stripped.slice(0, start)}${stripped.slice(end + 2)}`;
  }

  while (true) {
    const start = stripped.indexOf("\u001B[");
    if (start < 0) {
      break;
    }

    const end = Array.from(stripped.slice(start + 2)).findIndex((character) => {
      const codePoint = character.codePointAt(0);
      return (
        codePoint !== undefined &&
        ((codePoint >= 0x41 && codePoint <= 0x5a) || (codePoint >= 0x61 && codePoint <= 0x7a))
      );
    });
    if (end < 0) {
      break;
    }

    stripped = `${stripped.slice(0, start)}${stripped.slice(start + 3 + end)}`;
  }

  return stripped.length;
}

function borderedBlock(lines: readonly string[]): string {
  const width = Math.max(...lines.map(visibleTerminalLength));
  const top = `╭${"─".repeat(width + 2)}╮`;
  const bottom = `╰${"─".repeat(width + 2)}╯`;
  const body = lines.map((line) => `│ ${line}${" ".repeat(width - visibleTerminalLength(line))} │`);
  return [top, ...body, bottom].join("\n");
}

export function renderCompletionPage(options: {
  joinUrl: string;
  joinTokenExpiresAt?: string;
  joinTokenReusable?: boolean;
  projectId: string;
  workspaceRoot: string;
  tty?: boolean;
  hyperlinks?: boolean;
}): string {
  const isTty = options.tty ?? process.stdout.isTTY === true;
  const projectLabel = formatProjectLabel(options.workspaceRoot, options.projectId);
  const joinUrl = formatTerminalLink(options.joinUrl, { hyperlinks: options.hyperlinks === true });
  const joinValidity = formatJoinLinkValidity({
    ...(options.joinTokenExpiresAt === undefined ? {} : { expiresAt: options.joinTokenExpiresAt }),
    ...(options.joinTokenReusable === undefined ? {} : { reusable: options.joinTokenReusable }),
    includeRemaining: false,
  });
  const summaryLines = [
    "Tenso is hosting this project.",
    `Project: ${projectLabel}`,
    `Join URL: ${joinUrl}`,
    joinValidity,
  ];

  return [
    ...(isTty ? [CLEAR, renderTuttiTerminalLogo({ tty: true }), ""] : []),
    isTty ? borderedBlock(summaryLines) : summaryLines.join("\n"),
  ].join("\n");
}

export function renderFeishuCompletionPage(options: {
  feishuSetup?: FeishuSetupProjection;
  projectId: string;
  workspaceRoot: string;
  tty?: boolean;
}): string {
  const isTty = options.tty ?? process.stdout.isTTY === true;
  const summaryLines = [
    "Tenso is hosting this project.",
    `Project: ${formatProjectLabel(options.workspaceRoot, options.projectId)}`,
    "Collaboration surface: Feishu",
  ];
  if (options.feishuSetup?.state === "connected") {
    summaryLines.push("Feishu conversation: connected");
  } else if (
    options.feishuSetup?.state === "pairing_required" &&
    options.feishuSetup.visibility === "visible_once"
  ) {
    summaryLines.push(`Connect command: ${options.feishuSetup.command}`);
    summaryLines.push(`Connect code expires at: ${options.feishuSetup.expires_at}`);
  } else if (options.feishuSetup?.state === "pairing_required") {
    summaryLines.push(
      "Feishu conversation: pairing code is not recoverable; restart from Local Console to rotate it",
    );
  } else {
    summaryLines.push(
      "Feishu Owner: open this project through Local Console to connect an account",
    );
  }

  return [
    ...(isTty ? [CLEAR, renderTuttiTerminalLogo({ tty: true }), ""] : []),
    isTty ? borderedBlock(summaryLines) : summaryLines.join("\n"),
  ].join("\n");
}

async function ensureProviderConfigured(preparation: LaunchPreparationResult): Promise<void> {
  if (preparation.provider_status === "configured" || preparation.provider_status === "managed") {
    return;
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new LaunchError(
      "provider_configuration_required",
      "Provider credentials are not configured for this project",
      "Run `tenso provider setup` from an interactive terminal, then run `tenso launch` again.",
    );
  }

  await runProviderSetupTui({
    tuttiHome: preparation.tutti_home,
    projectId: preparation.project_id,
  });
}

export async function runForegroundLaunchCommand(options: {
  target?: string;
  yes: boolean;
}): Promise<void> {
  const workspacePath = resolveLaunchWorkspacePath({
    ...(options.target === undefined ? {} : { target: options.target }),
  });
  const result = await startLaunchProject({
    workspacePath,
    yes: options.yes,
    confirm: confirmFromTty,
  });
  process.stdout.write(
    `${formatLaunchLifecycleResult(result, { hyperlinks: process.stdout.isTTY })}\n`,
  );
  if (result.kind === "hosting") {
    await waitForForegroundHostShutdown(result.host);
  }
}

export async function runInternalHostRunCommand(options: {
  workspacePath: string;
  yes: boolean;
}): Promise<void> {
  const result = await startLaunchProject({
    workspacePath: options.workspacePath,
    yes: options.yes,
  });
  if (result.kind === "hosting") {
    await waitForForegroundHostShutdown(result.host);
  }
}

export async function runBackgroundLaunchCommand(options: {
  target?: string;
  yes: boolean;
}): Promise<void> {
  const workspacePath = resolveLaunchWorkspacePath({
    ...(options.target === undefined ? {} : { target: options.target }),
  });
  const preparation = await prepareLaunchProject({
    workspacePath,
    yes: options.yes,
    confirm: confirmFromTty,
  });
  await ensureProviderConfigured(preparation);

  const startup = spawnDetachedHost({
    tuttiHome: preparation.tutti_home,
    projectId: preparation.project_id,
    workspaceRoot: preparation.workspace_root,
  });
  const ready = await waitForManagedHostReady({
    tuttiHome: preparation.tutti_home,
    projectId: preparation.project_id,
    workspaceRoot: preparation.workspace_root,
    startupAttemptRef: startup.startup_attempt_ref,
  });
  if (preparation.machine_local.binding.surface_profile.kind === "feishu") {
    process.stdout.write(
      `${renderFeishuCompletionPage({
        ...(ready.feishu_setup === undefined ? {} : { feishuSetup: ready.feishu_setup }),
        projectId: preparation.project_id,
        workspaceRoot: preparation.workspace_root,
        tty: process.stdout.isTTY === true,
      })}\n`,
    );
    return;
  }
  if (ready.join_url === undefined) {
    throw new LaunchError(
      "relay_registration_failed",
      "Host started but Relay did not return a visible join URL",
      "Run `tenso invite` to rotate a fresh invite link.",
    );
  }

  process.stdout.write(
    `${renderCompletionPage({
      joinUrl: ready.join_url,
      projectId: preparation.project_id,
      workspaceRoot: preparation.workspace_root,
      tty: process.stdout.isTTY === true,
      hyperlinks: process.stdout.isTTY === true,
      ...(ready.join_token_expires_at === undefined
        ? {}
        : { joinTokenExpiresAt: ready.join_token_expires_at }),
      ...(ready.join_token_reusable === undefined
        ? {}
        : { joinTokenReusable: ready.join_token_reusable }),
    })}\n`,
  );
}
