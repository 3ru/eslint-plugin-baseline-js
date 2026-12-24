import { createRequire } from "node:module";
import type { ESLint, Rule } from "eslint";
import { configs } from "./configs/baseline";

export { BASELINE } from "./config";

import useBaseline from "./orchestrator/use-baseline";
import noAtomicsPause from "./rules/no-atomics-pause";
import noBigint64array from "./rules/no-bigint64array";
import noFunctionCallerArguments from "./rules/no-function-caller-arguments";
import noMathSumPrecise from "./rules/no-math-sum-precise";
import noTemporal from "./rules/no-temporal";

const pkg = createRequire(import.meta.url)("../package.json") as {
  name: string;
  version: string;
};

const meta: { name: string; version: string; namespace?: string } = {
  name: pkg.name,
  version: pkg.version,
  namespace: "baseline-js",
};

const rules: Record<string, Rule.RuleModule> = {
  "use-baseline": useBaseline,
  "no-atomics-pause": noAtomicsPause,
  "no-bigint64array": noBigint64array,
  "no-function-caller-arguments": noFunctionCallerArguments,
  "no-math-sum-precise": noMathSumPrecise,
  "no-temporal": noTemporal,
};

export default { meta, rules, configs } satisfies ESLint.Plugin;
