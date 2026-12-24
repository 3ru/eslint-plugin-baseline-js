import type { Rule } from "eslint";
import { builtinRules } from "eslint/use-at-your-own-risk";
import esx from "eslint-plugin-es-x";
import type { NamedRule } from "../baseline/mapping/types";
import importAttributes from "../rules/import-attributes";
import noAtomicsPause from "../rules/no-atomics-pause";
import noBigint64array from "../rules/no-bigint64array";
import noFunctionCallerArguments from "../rules/no-function-caller-arguments";
import noMathSumPrecise from "../rules/no-math-sum-precise";
import noTemporal from "../rules/no-temporal";
import regexpFlag from "../rules/regexp-flag";

const ownRules = {
  "import-attributes": importAttributes,
  "no-atomics-pause": noAtomicsPause,
  "no-bigint64array": noBigint64array,
  "no-function-caller-arguments": noFunctionCallerArguments,
  "no-math-sum-precise": noMathSumPrecise,
  "no-temporal": noTemporal,
  "regexp-flag": regexpFlag,
};

export type OwnRuleName = keyof typeof ownRules;

function findRule(delegate: NamedRule): Rule.RuleModule | undefined {
  switch (delegate.plugin) {
    case "core":
      return builtinRules.get(delegate.rule);
    case "es-x":
      return esx.rules[delegate.rule];
    case "self":
      return ownRules[delegate.rule];
  }
}

/** The installed versions of ESLint and eslint-plugin-es-x decide which of their rules exist. */
export function resolveDelegateRule(delegate: NamedRule): Rule.RuleModule {
  const rule = findRule(delegate);
  if (!rule) throw new Error(`The ${delegate.plugin} rule '${delegate.rule}' does not exist.`);
  return rule;
}
