import type { PROJECT_DOC_PATHS } from "./constants.js";
import type { ProjectDocsInitializationContext } from "./types.js";
import { readViewerTree } from "./viewer.js";

export type ProjectDocRepoFactHints = {
  directories: string[];
  root_files: string[];
  package_managers: string[];
  frameworks: string[];
  entrypoints: string[];
};

export function repoFactHints(workspaceRoot: string): ProjectDocRepoFactHints {
  const tree = readViewerTree({ workspaceRoot, depth: 2 });
  const paths = tree.items.map((entry) => entry.path);
  const rootEntries = tree.items.filter((entry) => entry.depth === 1);
  const rootFiles = rootEntries
    .filter((entry) => entry.kind === "file")
    .map((entry) => entry.path)
    .slice(0, 12);
  const directories = rootEntries
    .filter((entry) => entry.kind === "directory")
    .map((entry) => entry.path)
    .slice(0, 12);
  const pathSet = new Set(paths);
  const packageManagers: string[] = [];
  const frameworks: string[] = [];
  const entrypoints: string[] = [];

  if (pathSet.has("package.json")) {
    packageManagers.push("npm-compatible JavaScript package metadata");
  }
  if (pathSet.has("package-lock.json")) {
    packageManagers.push("npm lockfile");
  }
  if (pathSet.has("pnpm-lock.yaml")) {
    packageManagers.push("pnpm lockfile");
  }
  if (pathSet.has("yarn.lock")) {
    packageManagers.push("Yarn lockfile");
  }
  if (pathSet.has("pyproject.toml")) {
    packageManagers.push("Python pyproject");
  }
  if (pathSet.has("requirements.txt")) {
    packageManagers.push("Python requirements file");
  }
  if (pathSet.has("Dockerfile")) {
    frameworks.push("Docker");
  }
  if (pathSet.has("docker-compose.yml") || pathSet.has("docker-compose.yaml")) {
    frameworks.push("Docker Compose");
  }
  for (const candidate of [
    "src/main.ts",
    "src/main.tsx",
    "src/index.ts",
    "src/index.tsx",
    "src/App.tsx",
    "index.html",
    "server.js",
    "app.py",
    "main.py",
  ]) {
    if (pathSet.has(candidate)) {
      entrypoints.push(candidate);
    }
  }

  return {
    directories,
    root_files: rootFiles,
    package_managers: packageManagers,
    frameworks,
    entrypoints,
  };
}

export function projectDocTemplate(
  path: (typeof PROJECT_DOC_PATHS)[number],
  projectName: string,
  context: ProjectDocsInitializationContext | undefined,
  repoHints: ProjectDocRepoFactHints,
): string {
  const scratchpad = context?.scratchpad;
  if (path === "product.md") {
    const notes = [scratchpad?.background_summary, ...(scratchpad?.current_consensus ?? [])].filter(
      (value): value is string => typeof value === "string" && value.trim().length > 0,
    );
    return `# ${projectName}\n\n${notes.join("\n\n")}`.trimEnd();
  }
  const sections = ["# Development"];
  if (repoHints.package_managers.length > 0) {
    sections.push(`Package metadata: ${repoHints.package_managers.join(", ")}.`);
  }
  if (repoHints.entrypoints.length > 0) {
    sections.push(
      `Entry points: ${repoHints.entrypoints.map((path) => `\`${path}\``).join(", ")}.`,
    );
  }
  return sections.join("\n\n");
}
