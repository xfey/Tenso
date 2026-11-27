import type { TaskModuleId } from "@tutti/shared/ids";

import type { TaskCompileProposal } from "./workflows/index.js";

function nonBlankString(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }

  return value;
}

export function normalizeTaskCompileProposal(proposal: TaskCompileProposal): TaskCompileProposal {
  const normalizedTasks = proposal.tasks.map((task) => {
    const moduleTempKey = nonBlankString(task.module_temp_key);
    const existingModuleKey = nonBlankString(task.existing_module_key);
    const normalized: TaskCompileProposal["tasks"][number] = {
      title: task.title,
      summary: task.summary,
      contract: task.contract,
    };
    if (moduleTempKey !== undefined) {
      normalized.module_temp_key = moduleTempKey;
    }
    if (existingModuleKey !== undefined) {
      normalized.existing_module_key = existingModuleKey as TaskModuleId;
    }

    return normalized;
  });
  const referencedModuleTempKeys = new Set(
    normalizedTasks
      .map((task) => task.module_temp_key)
      .filter((value): value is string => value !== undefined),
  );

  return {
    modules: proposal.modules
      .filter((module) => referencedModuleTempKeys.has(module.temp_key))
      .map((module) => ({
        temp_key: module.temp_key,
        name: module.name,
      })),
    tasks: normalizedTasks,
  };
}
