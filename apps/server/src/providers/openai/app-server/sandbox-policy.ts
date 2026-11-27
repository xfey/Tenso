export type ReadOnlySandboxPolicyOptions = {
  networkEnabled?: boolean;
};

export type WorkspaceWriteSandboxPolicyOptions = {
  networkEnabled?: boolean;
};

export function createReadOnlySandboxPolicy(options: ReadOnlySandboxPolicyOptions = {}) {
  return {
    type: "readOnly" as const,
    networkAccess: options.networkEnabled ?? true,
  };
}

export function createWorkspaceWriteSandboxPolicy(
  writableRoot: string,
  options: WorkspaceWriteSandboxPolicyOptions = {},
) {
  return {
    type: "workspaceWrite" as const,
    writableRoots: [writableRoot],
    networkAccess: options.networkEnabled ?? true,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}
