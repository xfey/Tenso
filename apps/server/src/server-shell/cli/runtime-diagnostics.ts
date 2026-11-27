import { Value } from "@sinclair/typebox/value";
import { createEventRef } from "@tutti/shared/ids";
import { RuntimeDiagnosticSchema, type RuntimeDiagnostic } from "@tutti/shared/schemas/internal";
import type { SqliteDatabase } from "../../store/index.js";
import { procedureExecutionErrorFields } from "../../providers/error-diagnostics.js";

export function createRuntimeDiagnosticReporter(options: {
  db: SqliteDatabase;
  send: (reports: RuntimeDiagnostic[]) => Promise<string[]>;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  let running: Promise<void> | undefined, timer: ReturnType<typeof setInterval> | undefined;
  let closed = false,
    attempts = 0,
    nextAt = 0;
  async function drain() {
    if (closed || !options.db.open || now().getTime() < nextAt) return;
    try {
      options.db
        .prepare("DELETE FROM runtime_diagnostic_outbox WHERE created_at < ?")
        .run(new Date(now().getTime() - 30 * 86400_000).toISOString());
      const rows = options.db
        .prepare<
          [],
          { diagnostic_ref: string; report_json: string }
        >("SELECT diagnostic_ref,report_json FROM runtime_diagnostic_outbox ORDER BY rowid LIMIT 10")
        .all();
      if (!rows.length) return;
      const reports = rows.map((r) => JSON.parse(r.report_json) as unknown);
      if (!reports.every((r) => Value.Check(RuntimeDiagnosticSchema, r)))
        throw new Error("invalid_diagnostic");
      const accepted = await options.send(reports);
      if (!options.db.open) return;
      for (const ref of accepted)
        if (rows.some((r) => r.diagnostic_ref === ref))
          options.db
            .prepare("DELETE FROM runtime_diagnostic_outbox WHERE diagnostic_ref=?")
            .run(ref);
      attempts = 0;
      nextAt = 0;
    } catch {
      attempts++;
      nextAt = now().getTime() + Math.min(900_000, 15_000 * 2 ** Math.min(attempts, 6));
    }
  }
  function flush() {
    if (!running)
      running = drain().finally(() => {
        running = undefined;
      });
    return running;
  }
  return {
    capture(component: string, fields: Record<string, unknown>) {
      if (closed || !options.db.open) return;
      const code =
        fields.error_code ??
        fields.provider_failure_code ??
        fields.incident_code ??
        (typeof fields.stage === "string" && /failed|error/.test(fields.stage)
          ? fields.reason_code
          : typeof fields.error_name === "string"
            ? "unclassified_error"
            : undefined);
      if (typeof code !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,95}$/.test(code)) return;
      const error = Object.assign(new Error(), {
        name: typeof fields.error_name === "string" ? fields.error_name : "RuntimeError",
        code,
        details: fields.error_details ?? fields,
      });
      const source = [
        fields.workflow_ref,
        fields.activity_ref,
        fields.diagnostic_id,
        fields.chat_request_ref,
        fields.trigger_message_ref,
      ].find(
        (v) =>
          typeof v === "string" &&
          /^(?:wf|act|evt|msg|run_result|inv|task)_[0-9A-HJKMNP-TV-Z]{26}$/.test(v),
      );
      const report = {
        diagnostic_ref: createEventRef(),
        occurred_at: now().toISOString(),
        component,
        ...(typeof fields.stage === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(fields.stage)
          ? { stage: fields.stage }
          : {}),
        ...(source === undefined ? {} : { source_ref: source }),
        facts: procedureExecutionErrorFields(error),
      };
      if (!Value.Check(RuntimeDiagnosticSchema, report)) return;
      try {
        options.db
          .prepare("INSERT INTO runtime_diagnostic_outbox VALUES (?,?,?)")
          .run(report.diagnostic_ref, JSON.stringify(report), report.occurred_at);
        options.db
          .prepare(
            `DELETE FROM runtime_diagnostic_outbox WHERE created_at < ? OR rowid NOT IN
          (SELECT rowid FROM runtime_diagnostic_outbox ORDER BY rowid DESC LIMIT 1000)`,
          )
          .run(new Date(now().getTime() - 30 * 86400_000).toISOString());
      } catch {
        /* Diagnostics must not block project work or mask its original error. */
      }
    },
    flush,
    start() {
      if (timer || closed) return;
      timer = setInterval(() => {
        void flush().catch(() => {});
      }, 15_000);
      timer.unref();
      void flush().catch(() => {});
    },
    async close() {
      closed = true;
      if (timer) clearInterval(timer);
      await running;
    },
  };
}
