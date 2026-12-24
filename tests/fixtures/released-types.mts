import type { Rule } from "eslint";
import baselineJs from "eslint-plugin-baseline-js";

// Everything here compiled against the types of version 0.7.8, also the one exception.

type Preset = typeof baselineJs.configs.recommended;
type Config = ReturnType<Preset>;

export function findRule(name: string): Rule.RuleModule | undefined {
  return baselineJs.rules[name];
}

const preset = baselineJs.configs.recommended();
export const folder = preset.files[0].replace("**", "src");
export const pattern: `**/*.${string}` = baselineJs.configs["recommended-ts"]().files[0];
export const [level, options] = preset.rules["baseline-js/use-baseline"] as [string, object];

export const wrapped: Preset = (options) => ({ ...baselineJs.configs.recommended(options) });
export function withRules(rules: Record<string, unknown>): Config {
  return { ...preset, rules: { ...preset.rules, ...rules } };
}

export const substitute: typeof baselineJs = {
  meta: { name: "substitute", version: "1.0.0" },
  rules: {},
  configs: baselineJs.configs,
};

const files = ["**/*.{js,cjs,mjs,jsx}"] as const;
// @ts-expect-error A preset has the mutable `files` that ESLint's config type asks for.
export const rebuilt: Config = { files, rules: {} };

export const [mapped] = baselineJs.configs.baseline();
mapped?.files.push("**/*.vue");
