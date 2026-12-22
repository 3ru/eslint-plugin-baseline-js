import type { Rule } from "eslint";
import { getIncludedDescriptors, needsTypes } from "../baseline/loader";
import mapping from "../baseline/mapping/syntax";
import type { Delegate } from "../baseline/mapping/types";
import { isBeyondBaseline } from "../baseline/resolve";
import type { Descriptor } from "../baseline/types";
import {
  type BaselineOption,
  type CommonRuleOptions,
  type Detector,
  parseRuleOptions,
} from "../config";
import {
  type BuildOptions,
  type DescriptorIndex,
  indexDescriptors,
} from "../rules/feature-usage/builder";
import { resolveDelegateRule } from "../utils/delegate-resolver";
import { createFinderRule } from "../utils/finder-rule";

interface PlannedDelegate {
  readonly featureId: string;
  readonly delegate: Delegate;
  readonly rule: Rule.RuleModule;
}

export interface RulePlan {
  readonly target: BaselineOption;
  readonly delegates: readonly PlannedDelegate[];
  readonly mappedFeatureIds: ReadonlySet<string>;
  readonly descriptors: DescriptorIndex;
  readonly beyondBaseline: ReadonlySet<Descriptor>;
  readonly typed: BuildOptions["typed"];
  readonly ignoresNodeType: (nodeType: string) => boolean;
}

interface CachedPlans {
  readonly signature: string;
  readonly variants: Map<boolean, RulePlan>;
}

const cachedPlans = new WeakMap<CommonRuleOptions, CachedPlans>();

function usesTypes(
  option: "includeWebApis" | "includeJsBuiltins",
  detector: Detector | false,
  typesAvailable: boolean,
): boolean {
  if (!detector || detector.useTypes === "off") return false;
  if (detector.useTypes === "require" && !typesAvailable) {
    throw new Error(
      `'${option}' sets useTypes to 'require', but the parser provided no type information for this file. Set up typed linting in ESLint (https://baselinejs.vercel.app/docs#add-typescript), or set useTypes to 'auto' to skip the checks that need types.`,
    );
  }
  return typesAvailable;
}

function compilePlan(options: CommonRuleOptions, typesAvailable: boolean): RulePlan {
  const { target, webApis, jsBuiltins, ignoresFeature, ignoresNodeType } =
    parseRuleOptions(options);

  const delegates: PlannedDelegate[] = [];
  const mappedFeatureIds = new Set<string>();
  for (const [featureId, entries] of Object.entries(mapping)) {
    if (ignoresFeature(featureId)) continue;
    for (const delegate of entries) {
      const { compatKey, coveredBy } = delegate;
      if (!isBeyondBaseline(featureId, target, compatKey)) continue;
      if (coveredBy && isBeyondBaseline(coveredBy.featureId, target, coveredBy.compatKey)) continue;
      if (!compatKey) mappedFeatureIds.add(featureId);
      const rule = delegate.find
        ? createFinderRule(delegate.find)
        : resolveDelegateRule(delegate.plugin, delegate.rule);
      if (rule) delegates.push({ featureId, delegate, rule });
    }
  }

  const typedWeb = usesTypes("includeWebApis", webApis, typesAvailable);
  const typedJs = usesTypes("includeJsBuiltins", jsBuiltins, typesAvailable);
  function enabled(included: readonly Descriptor[], typed: boolean) {
    return included.filter(
      (descriptor) => (typed || !needsTypes(descriptor)) && !ignoresFeature(descriptor.featureId),
    );
  }
  const web = enabled(getIncludedDescriptors({ webApis }), typedWeb);
  const builtIns = enabled(getIncludedDescriptors({ jsBuiltins }), typedJs);
  const typed = new Set([...(typedWeb ? web : []), ...(typedJs ? builtIns : [])]);
  const candidates = [...web, ...builtIns];
  const beyondBaseline = new Set(
    candidates.filter((d) => isBeyondBaseline(d.featureId, target, d.compatKey)),
  );
  return {
    target,
    delegates,
    mappedFeatureIds,
    descriptors: indexDescriptors(
      candidates.filter((d) => beyondBaseline.has(d) || mappedFeatureIds.has(d.featureId)),
      (d) => typed.has(d),
    ),
    beyondBaseline,
    typed: typedWeb || typedJs ? { webApis: typedWeb } : undefined,
    ignoresNodeType,
  };
}

export function planFor(options: CommonRuleOptions, typesAvailable: boolean): RulePlan {
  const signature = JSON.stringify(options);
  let plans = cachedPlans.get(options);
  if (plans?.signature !== signature) {
    plans = { signature, variants: new Map() };
    cachedPlans.set(options, plans);
  }
  let plan = plans.variants.get(typesAvailable);
  if (!plan) {
    plan = compilePlan(options, typesAvailable);
    plans.variants.set(typesAvailable, plan);
  }
  return plan;
}
