export class AgentContextBadRequestError extends Error {
  readonly statusCode = 400;
  readonly code = "bad_request";

  constructor(message: string) {
    super(message);
    this.name = "AgentContextBadRequestError";
  }
}
