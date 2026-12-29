import { BASELINE, type BaselineOption } from "../config";

export type PresetOptions = {
  /** The Baseline target. Defaults to `"widely"`. */
  available?: BaselineOption;
  /** Alias for `available`, which takes precedence. */
  baseline?: BaselineOption;
  /** The severity of every report. Defaults to `"error"`. */
  level?: "error" | "warn";
  /** @deprecated Has no effect. */
  env?: "browser" | "worker" | "node";
};

export type PresetConfig<Files extends string[] = string[]> = {
  files: Files;
  rules: Record<string, any>;
};

/**
 * Call a preset to use it as a value. `extends` also takes its name, for the defaults.
 *
 * Only a legacy config can have `root`, so `ESLint.Plugin` accepts a preset, and TypeScript rejects
 * one that is used as a flat config without a call.
 */
export type Preset<Config> = ((options?: PresetOptions) => Config) & { root?: never };

export type Presets = {
  /** Mapped rules for JavaScript and TypeScript. */
  baseline: Preset<PresetConfig[]>;
  /** Mapped rules, Web APIs and built-ins for JavaScript. */
  recommended: Preset<PresetConfig<["**/*.{js,cjs,mjs,jsx}"]>>;
  /** The same checks for TypeScript, plus those that need the parser's type information. */
  "recommended-ts": Preset<PresetConfig<["**/*.{ts,tsx,mts,cts}"]>>;
};

function definePreset<Pattern extends string>(pattern: Pattern, detection?: "auto" | "type-aware") {
  return ({ available, baseline, level }: PresetOptions = {}): PresetConfig<[Pattern]> => ({
    files: [pattern],
    rules: {
      "baseline-js/use-baseline": [
        level ?? "error",
        {
          available: available ?? baseline ?? BASELINE.WIDELY,
          ...(detection && {
            includeWebApis: { preset: detection },
            includeJsBuiltins: { preset: detection },
          }),
        },
      ],
    },
  });
}

const baseline = definePreset("**/*.{js,cjs,mjs,jsx,ts,tsx,mts,cts}");
const recommended = definePreset("**/*.{js,cjs,mjs,jsx}", "auto");
const recommendedTs = definePreset("**/*.{ts,tsx,mts,cts}", "type-aware");

export const configs: Presets = {
  baseline: Object.assign((options?: PresetOptions) => [baseline(options)], baseline()),
  recommended: Object.assign(recommended, recommended()),
  "recommended-ts": Object.assign(recommendedTs, recommendedTs()),
};

// ESLint shows the `name` of a config in `extends`. For a preset, that is the function's name.
for (const [name, preset] of Object.entries(configs)) {
  Object.defineProperty(preset, "name", { value: `baseline-js/${name}` });
}
