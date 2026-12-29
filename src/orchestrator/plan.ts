import type { Rule } from "eslint";
import webApiDescriptors from "../baseline/data/descriptors.api";
import builtInDescriptors from "../baseline/data/descriptors.jsbi";
import mapping from "../baseline/mapping/syntax";
import type { Delegate, StatusSource } from "../baseline/mapping/types";
import { isBeyondBaseline } from "../baseline/resolve";
import type { Descriptor } from "../baseline/types";
import {
  type BaselineOption,
  type CommonRuleOptions,
  type Detector,
  parseRuleOptions,
} from "../config";
import { type DescriptorIndex, indexDescriptors } from "../rules/feature-usage/builder";
import { resolveDelegateRule } from "../utils/delegate-resolver";
import { createFinderRule } from "../utils/finder-rule";
import { planPrototypeChecks } from "./prototype-checks";

interface PlannedDelegate {
  readonly featureId: string;
  readonly delegate: Delegate;
  readonly rule: Rule.RuleModule;
}

export interface RulePlan {
  readonly target: BaselineOption;
  readonly delegates: readonly PlannedDelegate[];
  readonly prototypes: ReturnType<typeof planPrototypeChecks>;
  readonly mappedFeatureIds: ReadonlySet<string>;
  readonly descriptors: DescriptorIndex;
  readonly reported: ReadonlySet<Descriptor>;
  readonly typed: { readonly webApis: boolean; readonly jsBuiltins: boolean } | undefined;
  readonly ignoresNodeType: (nodeType: string) => boolean;
}

const plans = new Map<string, RulePlan>();

/** Whether the rule can match the descriptor only with type information. */
function needsTypes(descriptor: Descriptor): boolean {
  if ("typedOnly" in descriptor && descriptor.typedOnly) return true;
  if (descriptor.kind === "callMemberWithArgs" && descriptor.weakSymbolArgs) return false;
  return "iface" in descriptor && !descriptor.globals;
}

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
  const { target, webApis, jsBuiltins, ignores, ignoresNodeType } = parseRuleOptions(options);
  const reports = ({ featureId, compatKey }: StatusSource) =>
    !ignores(featureId, compatKey) && isBeyondBaseline(featureId, target, compatKey);

  const delegates: PlannedDelegate[] = [];
  const prototypes = new Map<string, Delegate>();
  const mappedFeatureIds = new Set<string>();
  for (const [featureId, entries] of Object.entries(mapping)) {
    for (const delegate of entries) {
      const { compatKey, coveredBy } = delegate;
      if (!reports({ featureId, compatKey }) || (coveredBy && reports(coveredBy))) continue;
      if (!compatKey) mappedFeatureIds.add(featureId);
      if (
        typesAvailable &&
        !delegate.find &&
        delegate.plugin === "es-x" &&
        delegate.checksPrototype
      ) {
        prototypes.set(featureId, delegate);
        continue;
      }
      const rule = delegate.find ? createFinderRule(delegate.find) : resolveDelegateRule(delegate);
      delegates.push({ featureId, delegate, rule });
    }
  }

  const typedWeb = usesTypes("includeWebApis", webApis, typesAvailable);
  const typedJs = usesTypes("includeJsBuiltins", jsBuiltins, typesAvailable);
  function enabled(all: readonly Descriptor[], detector: Detector | false, typed: boolean) {
    if (!detector) return [];
    return all.filter(
      (descriptor) => detector.includes(descriptor.featureId) && (typed || !needsTypes(descriptor)),
    );
  }
  const web = enabled(webApiDescriptors, webApis, typedWeb);
  const builtIns = enabled(builtInDescriptors, jsBuiltins, typedJs);
  const typed = new Set([...(typedWeb ? web : []), ...(typedJs ? builtIns : [])]);
  const candidates = [...web, ...builtIns];
  const reported = new Set(candidates.filter(reports));
  const prototypeChecks = planPrototypeChecks(prototypes);
  return {
    target,
    delegates,
    prototypes: prototypeChecks,
    mappedFeatureIds,
    descriptors: indexDescriptors(
      candidates.filter((d) => reported.has(d) || mappedFeatureIds.has(d.featureId)),
      (d) => typed.has(d),
      prototypeChecks?.names,
    ),
    reported,
    typed: typedWeb || typedJs ? { webApis: typedWeb, jsBuiltins: typedJs } : undefined,
    ignoresNodeType,
  };
}

/** Files with equal options share a plan. */
export function planFor(options: CommonRuleOptions, typesAvailable: boolean): RulePlan {
  const key = JSON.stringify([options, typesAvailable]);
  let plan = plans.get(key);
  if (!plan) {
    plan = compilePlan(options, typesAvailable);
    plans.set(key, plan);
  }
  return plan;
}
