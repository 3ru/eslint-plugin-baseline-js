import type { Rule } from "eslint";

/**
 * Named constants for Baseline string options.
 * Prefer using these to avoid typos in user configs.
 */
export const BASELINE = {
  WIDELY: "widely",
  NEWLY: "newly",
} as const;

export type BaselineName = (typeof BASELINE)[keyof typeof BASELINE];

/** A Baseline status, or the latest Baseline year to allow. */
export type BaselineOption = BaselineName | number;

type Schema = Exclude<Rule.RuleMetaData["schema"], readonly unknown[] | false | undefined>;

const TARGET = {
  anyOf: [{ enum: Object.values(BASELINE) }, { type: "number" }],
} as const satisfies Schema;

const STRINGS = { type: "array", items: { type: "string" } } as const satisfies Schema;

const DETECTOR = {
  anyOf: [
    { type: "boolean" },
    {
      type: "object",
      properties: {
        preset: { enum: ["auto", "safe", "type-aware", "heuristic"] },
        useTypes: { enum: ["off", "auto", "require"] },
        heuristics: { enum: ["off", "conservative", "aggressive"] },
        only: STRINGS,
        ignore: STRINGS,
      },
      additionalProperties: false,
    },
  ],
} as const satisfies Schema;

export const RULE_SCHEMA = {
  type: "object",
  properties: {
    available: TARGET,
    baseline: TARGET,
    ignoreFeatures: STRINGS,
    ignoreNodeTypes: STRINGS,
    includeWebApis: DETECTOR,
    includeJsBuiltins: DETECTOR,
  },
  additionalProperties: false,
} as const satisfies Schema;

interface Primitives {
  boolean: boolean;
  number: number;
  string: string;
}

type Accepted<S> = S extends { anyOf: readonly (infer Option)[] }
  ? Accepted<Option>
  : S extends { enum: readonly (infer Value)[] }
    ? Value
    : S extends { items: infer Item }
      ? Accepted<Item>[]
      : S extends { properties: infer Fields }
        ? { -readonly [Name in keyof Fields]?: Accepted<Fields[Name]> }
        : S extends { type: infer Name extends keyof Primitives }
          ? Primitives[Name]
          : never;

/** The options as users write them. */
export type CommonRuleOptions = Accepted<typeof RULE_SCHEMA>;

type DetectorInput = Accepted<typeof DETECTOR>;
type DetectorSettings = Exclude<DetectorInput, boolean>;
type TypeUse = NonNullable<DetectorSettings["useTypes"]>;

const PRESET_TYPE_USE = {
  safe: "off",
  heuristic: "off",
  auto: "auto",
  "type-aware": "auto",
} as const satisfies Record<NonNullable<DetectorSettings["preset"]>, TypeUse>;

export interface Detector {
  readonly useTypes: TypeUse;
  readonly includes: (featureId: string) => boolean;
}

/** The options as the rule reads them, with one target and every default applied. */
export interface RuleOptions {
  readonly target: BaselineOption;
  readonly webApis: Detector | false;
  readonly jsBuiltins: Detector | false;
  readonly ignores: (featureId: string, compatKey?: string) => boolean;
  readonly ignoresNodeType: (nodeType: string) => boolean;
}

function parseDetector(input: DetectorInput = false): Detector | false {
  if (input === false) return false;
  const {
    preset = "safe",
    useTypes = PRESET_TYPE_USE[preset],
    only = [],
    ignore = [],
  }: DetectorSettings = input === true ? {} : input;
  return {
    useTypes,
    includes: (featureId) =>
      (only.length === 0 || only.includes(featureId)) && !ignore.includes(featureId),
  };
}

function parsePatterns(
  option: "ignoreFeatures" | "ignoreNodeTypes",
  patterns: readonly string[] = [],
): (name: string) => boolean {
  const compiled = patterns.map((pattern) => {
    if (pattern.length < 2 || !pattern.startsWith("/") || !pattern.endsWith("/")) return pattern;
    try {
      return new RegExp(pattern.slice(1, -1));
    } catch (error) {
      if (error instanceof SyntaxError) {
        error.message = `Invalid ${option} pattern ${JSON.stringify(pattern)}. ${error.message}`;
      }
      throw error;
    }
  });
  return (name) =>
    compiled.some((pattern) => (pattern instanceof RegExp ? pattern.test(name) : pattern === name));
}

/** An entry names a feature, matches feature IDs as a pattern, or names one compatibility key. */
function parseIgnoreFeatures(entries: readonly string[] = []): RuleOptions["ignores"] {
  const ignoresFeature = parsePatterns("ignoreFeatures", entries);
  return (featureId, compatKey) =>
    ignoresFeature(featureId) || (compatKey !== undefined && entries.includes(compatKey));
}

export function parseRuleOptions(input: CommonRuleOptions): RuleOptions {
  return {
    target: input.available ?? input.baseline ?? BASELINE.WIDELY,
    webApis: parseDetector(input.includeWebApis),
    jsBuiltins: parseDetector(input.includeJsBuiltins),
    ignores: parseIgnoreFeatures(input.ignoreFeatures),
    ignoresNodeType: parsePatterns("ignoreNodeTypes", input.ignoreNodeTypes),
  };
}
