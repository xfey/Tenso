import type { RunLineage } from "@tutti/shared/domain";
import type { ActivityRef } from "@tutti/shared/ids";

export function toDomainRunLineage(lineage: {
  attempt: number;
  kind: RunLineage["kind"];
  parent_activity_ref?: string;
  root_activity_ref?: string;
}): RunLineage {
  return {
    attempt: lineage.attempt,
    kind: lineage.kind,
    ...(lineage.parent_activity_ref === undefined
      ? {}
      : { parent_activity_ref: lineage.parent_activity_ref as ActivityRef }),
    ...(lineage.root_activity_ref === undefined
      ? {}
      : { root_activity_ref: lineage.root_activity_ref as ActivityRef }),
  };
}
