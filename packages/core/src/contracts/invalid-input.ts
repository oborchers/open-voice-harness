/** What a schema validator reports about one failed rule. Its values are never repeated. */
export interface SchemaIssue {
  keyword: string;
  instancePath: string;
  params: object;
  message?: string | undefined;
  parentSchema?: unknown;
}

const MAX_ERRORS = 3;
const MAX_NAMES = 12;
const MAX_NAME_LENGTH = 40;
const MAX_PATH_LENGTH = 80;
const MAX_REASON_LENGTH = 400;

const clip = (text: string, max = MAX_NAME_LENGTH): string =>
  text.length > max ? `${text.slice(0, max - 3)}...` : text;

const names = (all: string[]): string =>
  `${all
    .slice(0, MAX_NAMES)
    .map((name) => clip(name))
    .join(', ')}${all.length > MAX_NAMES ? ', ...' : ''}`;

const where = ({ instancePath }: SchemaIssue): string =>
  instancePath === '' ? 'arguments' : `field ${clip(instancePath, MAX_PATH_LENGTH)}`;

function unknownField(issue: SchemaIssue, params: Record<string, unknown>): string {
  const parent = issue.parentSchema as
    | { properties?: Record<string, unknown>; patternProperties?: Record<string, unknown> }
    | undefined;
  const known = [
    ...Object.keys(parent?.properties ?? {}),
    ...Object.keys(parent?.patternProperties ?? {}).map((pattern) => `pattern ${pattern}`),
  ];
  const allowed = known.length ? `allowed fields: ${names(known)}` : 'no fields are allowed';
  return `unknown field "${clip(String(params['additionalProperty']))}" in ${where(issue)}; ${allowed}`;
}

function describeIssue(issue: SchemaIssue): string {
  const params = issue.params as Record<string, unknown>;
  const path = where(issue);
  if (issue.keyword === 'additionalProperties') return unknownField(issue, params);
  if (issue.keyword === 'required')
    return `missing required field "${clip(String(params['missingProperty']))}" in ${path}`;
  if (issue.keyword === 'type') return `${path} must be ${clip(String(params['type']))}`;
  // The allowed values come from the schema, not from the input.
  if (issue.keyword === 'enum' && Array.isArray(params['allowedValues']))
    return `${path} must be one of: ${names(params['allowedValues'].map(String))}`;
  return `${path} ${clip(issue.message ?? 'is invalid', 80)}`;
}

const isUnion = ({ keyword }: SchemaIssue) => keyword === 'anyOf' || keyword === 'oneOf';

/** The errors of a union's branches are alternatives, not rules that all apply. */
function describeAll(issues: SchemaIssue[]): string[] {
  // The outermost union is reported after its branches.
  const union = [...issues].reverse().find(isUnion);
  const plain = issues.filter((issue) => !isUnion(issue) && issue.keyword !== 'if');
  const described = [...new Set(plain.map(describeIssue))];
  if (!union) return described;
  const forms = described.slice(0, MAX_ERRORS).join(' or ');
  return [`${where(union)} must match one of the allowed forms${forms ? ` (${forms})` : ''}`];
}

/** Names the failing fields and their rules, never the values. */
export function describeInvalidInput(
  prefix: string,
  issues: readonly SchemaIssue[] | null | undefined,
): string {
  const reasons = describeAll((issues ?? []).slice(0, 10));
  if (reasons.length === 0) return prefix;
  const more = reasons.length > MAX_ERRORS ? '; ...' : '';
  return clip(`${prefix}: ${reasons.slice(0, MAX_ERRORS).join('; ')}${more}`, MAX_REASON_LENGTH);
}
