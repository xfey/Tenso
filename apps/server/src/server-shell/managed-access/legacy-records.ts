// The only compatibility boundary for 0.1.120 private records. This is not a
// network parser: callers still validate the complete current strict schema.
export function upgradeTieredPrivateRecord(value: unknown, withAuthority = false): unknown {
  if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1)
    return value;
  if (
    !("tier" in value) ||
    typeof value.tier !== "string" ||
    !["light", "high", "max"].includes(value.tier)
  )
    return value;
  const { tier, ...fields } = value;
  if (withAuthority && "authority" in fields) {
    const authority = fields.authority;
    if (
      !authority ||
      typeof authority !== "object" ||
      !("tier" in authority) ||
      authority.tier !== tier
    )
      return value;
    const projection: Record<string, unknown> = { ...authority };
    delete projection.tier;
    return { ...fields, version: 2, authority: projection };
  }
  return { ...fields, version: 2 };
}
