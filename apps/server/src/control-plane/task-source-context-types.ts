import type {
  ClarificationRequestPayload,
  ExternalReferenceDescriptor,
} from "@tutti/shared/schemas/api";

export type PromptSourceMessage = {
  role: "human" | "assistant" | "operator";
  author_display_name?: string;
  text: string;
  external_references?: ExternalReferenceDescriptor[];
};

export type TaskCompileClarificationContext = {
  request_payload: ClarificationRequestPayload;
  answer_messages: PromptSourceMessage[];
};
