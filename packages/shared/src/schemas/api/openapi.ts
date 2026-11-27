export type OpenApiHttpMethod = "get" | "post" | "put" | "patch" | "delete";

export type OpenApiParameterSource = "path" | "query";

export type BrowserFacingOpenApiParameter = {
  name: string;
  in: OpenApiParameterSource;
  required?: boolean;
  description?: string;
  schema: unknown;
};

export type BrowserFacingOpenApiResponse = {
  description: string;
  contentType?: string;
  schema?: unknown;
};

export type BrowserFacingOpenApiRoute = {
  method: OpenApiHttpMethod;
  path: string;
  summary: string;
  tags: readonly string[];
  parameters?: readonly BrowserFacingOpenApiParameter[];
  querystring?: unknown;
  requestBody?: unknown;
  responses: Record<number, BrowserFacingOpenApiResponse>;
};

export type BrowserFacingOpenApiDocumentOptions = {
  title: string;
  version: string;
  routes: readonly BrowserFacingOpenApiRoute[];
  errorSchema: unknown;
};

type OpenApiOperation = {
  summary: string;
  tags: readonly string[];
  parameters?: unknown[];
  requestBody?: unknown;
  responses: Record<string, unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemaProperties(schema: unknown): Record<string, unknown> {
  if (!isRecord(schema) || !isRecord(schema.properties)) {
    return {};
  }

  return schema.properties;
}

function schemaRequiredNames(schema: unknown): Set<string> {
  if (!isRecord(schema) || !Array.isArray(schema.required)) {
    return new Set();
  }

  return new Set(schema.required.filter((entry): entry is string => typeof entry === "string"));
}

function queryParametersFromSchema(schema: unknown): BrowserFacingOpenApiParameter[] {
  const properties = schemaProperties(schema);
  const required = schemaRequiredNames(schema);

  return Object.entries(properties).map(([name, propertySchema]) => ({
    name,
    in: "query" as const,
    required: required.has(name),
    schema: propertySchema,
  }));
}

function toOpenApiParameter(parameter: BrowserFacingOpenApiParameter): Record<string, unknown> {
  const result: Record<string, unknown> = {
    name: parameter.name,
    in: parameter.in,
    required: parameter.in === "path" ? true : parameter.required === true,
    schema: parameter.schema,
  };
  if (parameter.description !== undefined) {
    result.description = parameter.description;
  }

  return result;
}

function jsonContent(schema: unknown, contentType = "application/json"): Record<string, unknown> {
  return {
    [contentType]: {
      schema,
    },
  };
}

function operationForRoute(route: BrowserFacingOpenApiRoute): OpenApiOperation {
  const explicitParameters = route.parameters ?? [];
  const queryParameters =
    route.querystring === undefined ? [] : queryParametersFromSchema(route.querystring);
  const parameters = [...explicitParameters, ...queryParameters].map(toOpenApiParameter);
  const responses: Record<string, unknown> = {};

  for (const [statusCode, response] of Object.entries(route.responses)) {
    const openApiResponse: Record<string, unknown> = {
      description: response.description,
    };
    if (response.schema !== undefined) {
      openApiResponse.content = jsonContent(response.schema, response.contentType);
    }
    responses[statusCode] = openApiResponse;
  }

  responses.default = {
    description: "API error response",
    content: jsonContent({ $ref: "#/components/schemas/ApiErrorResponse" }),
  };

  const operation: OpenApiOperation = {
    summary: route.summary,
    tags: route.tags,
    responses,
  };
  if (parameters.length !== 0) {
    operation.parameters = parameters;
  }
  if (route.requestBody !== undefined) {
    operation.requestBody = {
      required: true,
      content: jsonContent(route.requestBody),
    };
  }

  return operation;
}

export function createBrowserFacingOpenApiDocument(
  options: BrowserFacingOpenApiDocumentOptions,
): Record<string, unknown> {
  const paths: Record<string, Record<string, OpenApiOperation>> = {};

  for (const route of options.routes) {
    const pathItem = paths[route.path] ?? {};
    pathItem[route.method] = operationForRoute(route);
    paths[route.path] = pathItem;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: options.title,
      version: options.version,
    },
    paths,
    components: {
      schemas: {
        ApiErrorResponse: options.errorSchema,
      },
    },
  };
}
