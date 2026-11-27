export const ARTIFACT_INSPECTOR_PROTOCOL = "tutti.artifact-inspector" as const;
export const ARTIFACT_INSPECTOR_VERSION = 1 as const;

export type ArtifactElementKind = "control" | "content" | "container";

export type ArtifactSemanticContext = {
  tag_name: string;
  role?: string;
  accessible_name?: string;
};

export type ArtifactSemanticState = {
  expanded?: boolean;
  selected?: boolean;
  checked?: boolean;
  pressed?: boolean;
  disabled?: boolean;
};

export type ArtifactSemanticSnapshot = {
  element_kind: ArtifactElementKind;
  tag_name: string;
  role?: string;
  accessible_name?: string;
  text_excerpt?: string;
  context: ArtifactSemanticContext[];
  state?: ArtifactSemanticState;
};

export type ArtifactSelectorPathSegment = {
  root: "document" | "open_shadow_root";
  selector: string;
};

export type ArtifactElementAnchor = {
  version: 1;
  explicit_anchor?: string;
  stable_attributes?: {
    id?: string;
    test_id?: string;
  };
  semantic_path: Array<{
    role?: string;
    accessible_name?: string;
  }>;
  selector_path: ArtifactSelectorPathSegment[];
};

export type ArtifactElementTarget = {
  snapshot: ArtifactSemanticSnapshot;
  anchor: ArtifactElementAnchor;
  fallback_context?: {
    snapshot: ArtifactSemanticSnapshot;
    anchor: ArtifactElementAnchor;
  };
};

export type ArtifactCandidateSummary = ArtifactSemanticSnapshot & {
  candidate_index: number;
};

export type ArtifactCandidateLadder = {
  recommended_index: number;
  candidates: Array<{
    element: Element;
    summary: ArtifactCandidateSummary;
  }>;
};

export type ArtifactResolution =
  | { status: "exact"; element: Element }
  | { status: "context_only"; element: Element }
  | { status: "ambiguous" }
  | { status: "missing" };
