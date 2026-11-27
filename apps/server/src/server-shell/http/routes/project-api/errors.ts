export class HostProjectForbiddenError extends Error {
  readonly statusCode = 403;
  readonly code = "forbidden";

  constructor() {
    super("Relay session is not allowed for this host project");
    this.name = "HostProjectForbiddenError";
  }
}

export class HostProjectBadRequestError extends Error {
  readonly statusCode = 400;
  readonly code = "bad_request";

  constructor(message: string) {
    super(message);
    this.name = "HostProjectBadRequestError";
  }
}

export class HostProjectValidationError extends Error {
  readonly statusCode = 422;
  readonly code = "validation_failed";

  constructor(message: string) {
    super(message);
    this.name = "HostProjectValidationError";
  }
}

export class HostProjectStoreUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = "host_unavailable";

  constructor() {
    super("Host project store is unavailable");
    this.name = "HostProjectStoreUnavailableError";
  }
}

export class HostProjectNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code = "not_found";

  constructor(message = "Resource was not found") {
    super(message);
    this.name = "HostProjectNotFoundError";
  }
}
