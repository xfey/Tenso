import { Value } from "@sinclair/typebox/value";
import {
  ChatRequestStatusSchema,
  CurrentWorklistSubmissionSchema,
  type ChatRequestStatus,
  type CurrentWorklistSubmission,
} from "@tutti/shared/schemas/api";
import { TuttiApiError } from "./errors.js";

function invalidStatus(): never {
  throw new TuttiApiError({
    message: "Request status could not be verified",
    code: "response_parse_error",
    statusCode: 200,
    retryable: true,
    details: { reason_code: "invalid_request_status" },
  });
}

export function parseChatRequestStatus(value: unknown, messageId: string): ChatRequestStatus {
  if (!Value.Check(ChatRequestStatusSchema, value) || value.operation.ref !== messageId)
    return invalidStatus();
  return value;
}

export function parseWorklistSubmission(
  value: unknown,
  workflowRef?: string,
): CurrentWorklistSubmission {
  if (
    !Value.Check(CurrentWorklistSubmissionSchema, value) ||
    (workflowRef !== undefined &&
      value.request !== null &&
      value.request.operation.ref !== workflowRef)
  )
    return invalidStatus();
  return value;
}
