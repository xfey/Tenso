import type {
  ProviderUsageBreakdownProjection,
  ProviderUsageCategory,
  ProviderUsageModelSummaryProjection,
  ProviderUsageProjection,
  ProviderUsageSourceSummaryProjection,
} from "@tutti/shared/schemas/api";
import type { ActivityRef, RunResultId, TaskId, WorkflowInvocationRef } from "@tutti/shared/ids";
import type { RunLineage } from "@tutti/shared/domain";

import type { OpenAiTokenUsage } from "../providers/openai/token-usage.js";
import type { SqliteDatabase } from "../store/index.js";

export type ProviderUsageEventInput = {
  provider: "openai";
  source: string;
  model?: string;
  usage: OpenAiTokenUsage;
  activity_ref?: ActivityRef;
  workflow_ref?: WorkflowInvocationRef;
  task_id?: TaskId;
  run_result_id?: RunResultId;
  run_lineage_kind?: RunLineage["kind"];
  now?: () => Date;
};

export type ProviderUsageRecorder = (input: ProviderUsageEventInput) => void;

export type ProviderUsageAnchorLookup = {
  activity_ref?: ActivityRef;
  workflow_ref?: WorkflowInvocationRef;
  task_id?: TaskId;
  run_result_id?: RunResultId;
};

type ProviderUsageAnchorQueryOptions = {
  sources?: readonly string[];
};

type ProviderUsageBreakdownRow = {
  input_tokens: number | null;
  cached_input_tokens: number | null;
  output_tokens: number | null;
  reasoning_output_tokens: number | null;
  total_tokens: number | null;
  event_count: number | null;
};

type ProviderUsageSourceRow = ProviderUsageBreakdownRow & {
  source: string;
};

type ProviderUsageModelRow = ProviderUsageBreakdownRow & {
  model: string | null;
};

const EMPTY_BREAKDOWN: ProviderUsageBreakdownProjection = {
  input_tokens: 0,
  cached_input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
  total_tokens: 0,
  event_count: 0,
};

const SOURCE_LABELS: Record<string, { label: string; category: ProviderUsageCategory }> = {
  workspace_write_run: { label: "Implementation", category: "implementation" },
  follow_up_run: { label: "Follow-up run", category: "implementation" },
  pipeline_self_correction: { label: "Self-correction", category: "implementation" },
  artifact_applicability: { label: "Artifact applicability", category: "planning" },
  task_compile: { label: "Worklist planning", category: "planning" },
  scratchpad_refresh: { label: "Scratchpad sync", category: "planning" },
  project_brief_refresh: { label: "Project brief", category: "context" },
  project_context_bootstrap: { label: "Project context setup", category: "context" },
  context_sync: { label: "Docs sync", category: "context" },
  reference_summary_refresh: { label: "Reference processing", category: "context" },
  follow_up_check: { label: "Follow-up check", category: "planning" },
  chat_assistant: { label: "Project Q&A", category: "qna" },
};

export function providerUsageSourceMetadata(
  source: string,
): Pick<ProviderUsageSourceSummaryProjection, "label" | "category"> {
  return SOURCE_LABELS[source] ?? { label: source, category: "other" };
}

function breakdownFromRow(
  row: ProviderUsageBreakdownRow | undefined,
): ProviderUsageBreakdownProjection {
  if (row === undefined) {
    return { ...EMPTY_BREAKDOWN };
  }

  return {
    input_tokens: row.input_tokens ?? 0,
    cached_input_tokens: row.cached_input_tokens ?? 0,
    output_tokens: row.output_tokens ?? 0,
    reasoning_output_tokens: row.reasoning_output_tokens ?? 0,
    total_tokens: row.total_tokens ?? 0,
    event_count: row.event_count ?? 0,
  };
}

function usageBreakdownSelect(whereClause = ""): string {
  return `
    SELECT
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(reasoning_output_tokens), 0) AS reasoning_output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COUNT(*) AS event_count
    FROM provider_usage_events
    ${whereClause}
  `;
}

function usageAnchorWhereClause(
  anchors: ProviderUsageAnchorLookup,
  options: ProviderUsageAnchorQueryOptions = {},
): { whereClause: string; params: string[] } | null {
  const clauses: string[] = [];
  const params: string[] = [];
  if (anchors.activity_ref !== undefined) {
    clauses.push("activity_ref = ?");
    params.push(anchors.activity_ref);
  }
  if (anchors.workflow_ref !== undefined) {
    clauses.push("workflow_ref = ?");
    params.push(anchors.workflow_ref);
  }
  if (anchors.task_id !== undefined) {
    clauses.push("task_id = ?");
    params.push(anchors.task_id);
  }
  if (anchors.run_result_id !== undefined) {
    clauses.push("run_result_id = ?");
    params.push(anchors.run_result_id);
  }
  if (clauses.length === 0) {
    return null;
  }
  const sourceFilter =
    options.sources === undefined || options.sources.length === 0
      ? ""
      : ` AND source IN (${options.sources.map(() => "?").join(", ")})`;

  return {
    whereClause: `WHERE (${clauses.join(" OR ")})${sourceFilter}`,
    params: [...params, ...(options.sources ?? [])],
  };
}

export function recordProviderUsageEvent(db: SqliteDatabase, input: ProviderUsageEventInput): void {
  const recordedAt = (input.now ?? (() => new Date()))().toISOString();
  db.prepare<
    [
      string,
      string,
      string | null,
      number,
      number,
      number,
      number,
      number,
      string,
      string | null,
      string | null,
      string | null,
      string | null,
      string | null,
    ],
    never
  >(
    `
      INSERT INTO provider_usage_events (
        provider,
        source,
        model,
        input_tokens,
        cached_input_tokens,
        output_tokens,
        reasoning_output_tokens,
        total_tokens,
        recorded_at,
        activity_ref,
        workflow_ref,
        task_id,
        run_result_id,
        run_lineage_kind
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    input.provider,
    input.source,
    input.model ?? null,
    input.usage.input_tokens,
    input.usage.cached_input_tokens,
    input.usage.output_tokens,
    input.usage.reasoning_output_tokens,
    input.usage.total_tokens,
    recordedAt,
    input.activity_ref ?? null,
    input.workflow_ref ?? null,
    input.task_id ?? null,
    input.run_result_id ?? null,
    input.run_lineage_kind ?? null,
  );
}

export function readProviderUsageBreakdownForAnchors(
  db: SqliteDatabase,
  anchors: ProviderUsageAnchorLookup,
  options: ProviderUsageAnchorQueryOptions = {},
): ProviderUsageBreakdownProjection {
  const anchorWhere = usageAnchorWhereClause(anchors, options);
  if (anchorWhere === null) {
    return { ...EMPTY_BREAKDOWN };
  }

  return breakdownFromRow(
    db
      .prepare<string[], ProviderUsageBreakdownRow>(usageBreakdownSelect(anchorWhere.whereClause))
      .get(...anchorWhere.params),
  );
}

export function readProviderUsageSourceSummariesForAnchors(
  db: SqliteDatabase,
  anchors: ProviderUsageAnchorLookup,
  options: ProviderUsageAnchorQueryOptions = {},
): ProviderUsageSourceSummaryProjection[] {
  const anchorWhere = usageAnchorWhereClause(anchors, options);
  if (anchorWhere === null) {
    return [];
  }

  const rows = db
    .prepare<string[], ProviderUsageSourceRow>(
      `
        SELECT
          source,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens,
          COALESCE(SUM(reasoning_output_tokens), 0) AS reasoning_output_tokens,
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COUNT(*) AS event_count
        FROM provider_usage_events
        ${anchorWhere.whereClause}
        GROUP BY source
        ORDER BY total_tokens DESC, source ASC
      `,
    )
    .all(...anchorWhere.params);

  return rows.map((row) => ({
    source: row.source,
    ...providerUsageSourceMetadata(row.source),
    ...breakdownFromRow(row),
  }));
}

export function readProviderUsageModelSummariesForAnchors(
  db: SqliteDatabase,
  anchors: ProviderUsageAnchorLookup,
  options: ProviderUsageAnchorQueryOptions = {},
): ProviderUsageModelSummaryProjection[] {
  const anchorWhere = usageAnchorWhereClause(anchors, options);
  if (anchorWhere === null) {
    return [];
  }

  const rows = db
    .prepare<string[], ProviderUsageModelRow>(
      `
        SELECT
          model,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens,
          COALESCE(SUM(reasoning_output_tokens), 0) AS reasoning_output_tokens,
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COUNT(*) AS event_count
        FROM provider_usage_events
        ${anchorWhere.whereClause}
        GROUP BY model
        ORDER BY total_tokens DESC, model ASC
      `,
    )
    .all(...anchorWhere.params);

  return rows.map((row) => ({
    model: row.model ?? "unknown",
    ...breakdownFromRow(row),
  }));
}

export function readProviderUsageProjection(
  db: SqliteDatabase,
  options: { now?: () => Date } = {},
): ProviderUsageProjection {
  const now = (options.now ?? (() => new Date()))();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const last7Days = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const last30Days = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const totals = breakdownFromRow(
    db.prepare<[], ProviderUsageBreakdownRow>(usageBreakdownSelect()).get(),
  );
  const bySourceRows = db
    .prepare<[], ProviderUsageSourceRow>(
      `
        SELECT
          source,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens,
          COALESCE(SUM(reasoning_output_tokens), 0) AS reasoning_output_tokens,
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COUNT(*) AS event_count
        FROM provider_usage_events
        GROUP BY source
        ORDER BY total_tokens DESC, source ASC
      `,
    )
    .all();
  const byModelRows = db
    .prepare<[], ProviderUsageModelRow>(
      `
        SELECT
          model,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens,
          COALESCE(SUM(reasoning_output_tokens), 0) AS reasoning_output_tokens,
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COUNT(*) AS event_count
        FROM provider_usage_events
        GROUP BY model
        ORDER BY total_tokens DESC, model ASC
      `,
    )
    .all();

  return {
    total_tokens: totals.total_tokens,
    totals,
    by_source: bySourceRows.map((row) => ({
      source: row.source,
      ...providerUsageSourceMetadata(row.source),
      ...breakdownFromRow(row),
    })),
    by_model: byModelRows.map((row) => ({
      model: row.model ?? "unknown",
      ...breakdownFromRow(row),
    })),
    recent_windows: {
      today: breakdownFromRow(
        db
          .prepare<
            [string],
            ProviderUsageBreakdownRow
          >(usageBreakdownSelect("WHERE recorded_at >= ?"))
          .get(todayStart.toISOString()),
      ),
      last_7_days: breakdownFromRow(
        db
          .prepare<
            [string],
            ProviderUsageBreakdownRow
          >(usageBreakdownSelect("WHERE recorded_at >= ?"))
          .get(last7Days.toISOString()),
      ),
      last_30_days: breakdownFromRow(
        db
          .prepare<
            [string],
            ProviderUsageBreakdownRow
          >(usageBreakdownSelect("WHERE recorded_at >= ?"))
          .get(last30Days.toISOString()),
      ),
    },
  };
}
