export class OpenAiProviderConfigError extends Error {
  constructor(
    public readonly code:
      | "json_parse_failed"
      | "toml_parse_failed"
      | "not_object"
      | "unknown_field"
      | "invalid_provider"
      | "invalid_auth_kind"
      | "credential_ref_missing"
      | "invalid_field",
    public readonly field?: string,
  ) {
    super(
      field === undefined
        ? `OpenAI provider config error: ${code}`
        : `OpenAI provider config error: ${code} at ${field}`,
    );
    this.name = "OpenAiProviderConfigError";
  }
}
