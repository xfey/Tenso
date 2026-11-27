import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ArtifactsPanel,
  TimelinePagePanel,
  ReferencesPanel,
  EmbeddedProjectDiagnosticDetails,
  EmbeddedProjectSurface,
  type TimelineEventItem,
} from "./index.js";

describe("Feishu experience components", () => {
  it("omits the ready project identity without removing entry and authorization headings", () => {
    const compact = renderToStaticMarkup(
      <EmbeddedProjectSurface brand="Tenso" projectName="Launch Room" showProjectName={false}>
        Scratchpad content
      </EmbeddedProjectSurface>,
    );
    expect(compact).not.toContain("Launch Room");
    expect(compact).not.toContain("embedded-project-identity");
    expect(compact).toContain("Tenso");
    for (const projectName of ["Opening Tenso", "Tenso isn’t available", "Document access"]) {
      const markup = renderToStaticMarkup(
        <EmbeddedProjectSurface brand="Tenso" projectName={projectName} meta="Feishu project">
          Entry content
        </EmbeddedProjectSurface>,
      );
      expect(markup).toContain(`<h1>${projectName}</h1>`);
      expect(markup).toContain("Feishu project");
    }
  });
  it("omits Artifact chrome only in the explicit preview presentation", () => {
    for (const presentation of ["panel", "preview"] as const) {
      const markup = renderToStaticMarkup(
        <ArtifactsPanel
          presentation={presentation}
          state={{
            status: "declared",
            title: "Example",
            previewStatus: "ready",
            previewUrl: "/preview",
          }}
        />,
      );
      expect(markup.includes('class="panel-header"')).toBe(presentation === "panel");
      expect(markup).toContain('title="Example artifact preview"');
      expect(markup).toContain('sandbox="allow-scripts allow-forms allow-same-origin"');
      expect(markup).not.toContain("is-phone-preview");
    }
    const phone = renderToStaticMarkup(
      <ArtifactsPanel presentation="preview" viewport="phone" state={{ status: "loading" }} />,
    );
    expect(phone).toContain("is-phone-preview");
    expect(phone).not.toContain('aria-label="Preview size"');
    const failed = renderToStaticMarkup(
      <ArtifactsPanel
        presentation="preview"
        state={{ status: "loading" }}
        error="Preview unavailable"
      />,
    );
    expect(failed).toContain("Preview unavailable");
  });

  it("keeps desktop Timeline audit chrome and expansion but uses list-only sheet presentation", () => {
    const items: TimelineEventItem[] = [
      {
        id: "event",
        title: "Release",
        occurredAt: "Sep 11, 2026, 19:10",
        trace: { tone: "neutral", result: { summary: "Accepted evidence" }, links: [] },
      },
    ];
    const props = {
      items,
      tokenOverview: { totalLabel: "1,234" },
      defaultExpandedItemIds: ["event"],
    };
    const desktop = renderToStaticMarkup(<TimelinePagePanel {...props} />);
    const sheet = renderToStaticMarkup(<TimelinePagePanel {...props} presentation="sheet" />);
    for (const text of [
      "Task traceability",
      "Total tokens",
      "Accepted evidence",
      'class="panel-header"',
    ]) {
      expect(desktop).toContain(text);
      expect(sheet).not.toContain(text);
    }
    expect(sheet).toContain('aria-haspopup="dialog"');
    expect(sheet).toContain("Sep 11, 2026, 19:10");
    expect(sheet).not.toContain("timeline-event-marker");
  });
  it("preserves standalone References defaults and accepts explicit project-file framing", () => {
    const standalone = renderToStaticMarkup(<ReferencesPanel files={[]} />);
    const feishu = renderToStaticMarkup(
      <ReferencesPanel
        files={[]}
        title="Project files"
        description="Historical copies are not live sources."
      />,
    );
    expect(standalone).toContain('aria-label="References"');
    expect(standalone).not.toContain("has-description");
    expect(feishu).toContain('aria-label="Project files"');
    expect(feishu).toContain("Historical copies are not live sources.");
  });

  it("keeps diagnostic identity and copy action inside the disclosure", () => {
    const markup = renderToStaticMarkup(
      <EmbeddedProjectDiagnosticDetails
        diagnosticId="fdiag_test"
        rows={[["Stage", "scratchpad"]]}
        onCopy={() => Promise.resolve()}
      />,
    );
    expect(markup).toContain("fdiag_test");
    expect(markup.indexOf("<details>")).toBeLessThan(markup.indexOf("fdiag_test"));
    expect(markup).toContain("<details>");
    expect(markup).toContain("Copy diagnostics");
    expect(markup).toContain("scratchpad");
  });
});
