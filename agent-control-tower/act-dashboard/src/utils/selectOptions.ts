/**
 * Structured SELECT choices carried by an ask's `optionsJson`.
 *
 * Native permission asks reuse the same column for the core's decision set
 * (`optionId` / `choice: ALLOW_ONCE|DENY` / `kind`), which is a binary or
 * one-shot permission model and must stay with the Approve/Deny surfaces.
 * Only non-native rows shaped `{ key?, label, detail?, recommended? }` with at
 * least two labelled entries are multi-option SELECT cards.
 */
export interface SelectOption {
  key?: string;
  label: string;
  detail?: string;
  recommended?: boolean;
}

type UnknownRecord = Record<string, unknown>;

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Any native permission marker makes the whole payload non-SELECT. */
function isNativePermissionOption(option: UnknownRecord): boolean {
  return (
    nonEmptyString(option.optionId) !== null
    || nonEmptyString(option.kind) !== null
    || nonEmptyString(option.choice) !== null
  );
}

export function parseSelectOptions(
  optionsJson: string | null | undefined,
): SelectOption[] {
  if (!optionsJson) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(optionsJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || parsed.length < 2) return [];

  const options: SelectOption[] = [];
  for (const entry of parsed) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const option = entry as UnknownRecord;
    if (isNativePermissionOption(option)) return [];

    const label = nonEmptyString(option.label);
    if (label === null) return [];

    const key = nonEmptyString(option.key);
    const detail = nonEmptyString(option.detail);
    options.push({
      ...(key !== null ? { key } : {}),
      label,
      ...(detail !== null ? { detail } : {}),
      ...(option.recommended === true ? { recommended: true } : {}),
    });
  }

  return options.length >= 2 ? options : [];
}
