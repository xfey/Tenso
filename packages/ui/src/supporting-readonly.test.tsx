import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProjectSupportingNavigation, SkillsPanel } from "./index.js";

describe("supporting read-only panels", () => {
  it("hides all skill writes even when callbacks are accidentally supplied", () => {
    const markup = renderToStaticMarkup(
      <SkillsPanel
        readOnly
        marketplace={[{ name: "hidden", description: "Hidden market", selected: true }]}
        onInstallSkill={() => undefined}
        skills={[{ name: "review", description: "Read decisions", selected: true }]}
        detail={{
          title: "review",
          skillMd: "<script>alert(1)</script>\n![tracking](https://tracker.test/a.png)",
        }}
        onUploadSkill={() => undefined}
        onDeleteSkill={() => undefined}
      />,
    );
    expect(markup).toContain("&lt;script&gt;");
    expect(markup).toContain("Skill markdown for review");
    expect(markup).not.toMatch(
      /<script|<img|type="file"|>Import ZIP<|>Remove<|>Install<|Hidden market|Discover/u,
    );
  });

  it("uses local secondary buttons and a return action, not Workspace links", () => {
    const menu = renderToStaticMarkup(<ProjectSupportingNavigation onSelect={() => undefined} />);
    expect(menu).toContain("Skills");
    expect(menu).toContain("Timeline");
    expect(menu).not.toContain("Project Docs");
    expect(menu).not.toContain("href=");
    const back = renderToStaticMarkup(
      <ProjectSupportingNavigation activeSection="skills" onSelect={() => undefined} />,
    );
    expect(back).toContain("Back to Project");
    expect(back).not.toContain(">Timeline<");
  });
});
