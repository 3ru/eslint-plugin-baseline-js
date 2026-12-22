import type { Rule } from "eslint";
import type { Node } from "estree";
import type { Delegate } from "../baseline/mapping/types";
import { type CommonRuleOptions, RULE_SCHEMA } from "../config";
import { buildListeners } from "../rules/feature-usage/builder";
import importAttributes from "../rules/import-attributes";
import noAtomicsPause from "../rules/no-atomics-pause";
import noBigint64array from "../rules/no-bigint64array";
import noFunctionCallerArguments from "../rules/no-function-caller-arguments";
import noMathSumPrecise from "../rules/no-math-sum-precise";
import noTemporal from "../rules/no-temporal";
import regexpFlag from "../rules/regexp-flag";
import { stripChain } from "../util/ast";
import { createErasedCheck, isDeclarationFile } from "../util/erased-code";
import { getTypedParserServices } from "../util/typed-parser-services";
import { listResolverPlugins, registerSelfRules } from "../utils/delegate-resolver";
import { combineListeners } from "../utils/listeners";
import { baselineMessage, delegateSubject, descriptorSubject } from "./messages";
import { planFor } from "./plan";

const EMPTY_OPTIONS: CommonRuleOptions = {};

function unwrapReportedChain(node: object): object {
  while (
    "type" in node &&
    node.type === "ChainExpression" &&
    "expression" in node &&
    typeof node.expression === "object" &&
    node.expression !== null
  ) {
    node = node.expression;
  }
  return node;
}

function delegateReference(node: object): object {
  const reference = unwrapReportedChain(node);
  if (
    "type" in reference &&
    (reference.type === "CallExpression" || reference.type === "NewExpression") &&
    "callee" in reference &&
    typeof reference.callee === "object" &&
    reference.callee !== null
  ) {
    return unwrapReportedChain(reference.callee);
  }
  return reference;
}

function delegateHost(ctx: Rule.RuleContext) {
  // SAFETY: ESLint 9 and 10 expose different subsets of these fields.
  const { settings, parserOptions, parserServices, languageOptions } = ctx as unknown as {
    readonly settings?: unknown;
    readonly parserOptions?: object;
    readonly parserServices?: unknown;
    readonly languageOptions?: { readonly parserOptions?: object };
  };
  // An ES-X rule reports only syntax that the configured ECMAScript version lacks.
  const ecmaVersion = 3;
  return {
    sourceCode: ctx.sourceCode,
    settings,
    parserServices: parserServices ?? ctx.sourceCode.parserServices,
    parserOptions: { ...parserOptions, ecmaVersion },
    languageOptions: {
      ...languageOptions,
      ecmaVersion,
      parserOptions: { ...languageOptions?.parserOptions, ecmaVersion },
    },
  };
}

// Register project-local rules once so they can be resolved via the 'self' plugin.
const SELF_RULES: Record<string, Rule.RuleModule> = {
  "import-attributes": importAttributes,
  "no-atomics-pause": noAtomicsPause,
  "no-bigint64array": noBigint64array,
  "no-function-caller-arguments": noFunctionCallerArguments,
  "no-math-sum-precise": noMathSumPrecise,
  "no-temporal": noTemporal,
  "regexp-flag": regexpFlag,
};
registerSelfRules(SELF_RULES);

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "Enforce JS Baseline by delegating to underlying syntax rules (es-x)",
      url: "https://baselinejs.vercel.app/docs/config#rule-options",
    },
    schema: [RULE_SCHEMA],
  },
  create(ctx) {
    const sourceCode = ctx.sourceCode;
    const ast = sourceCode.ast as { type?: string } | undefined;
    // Avoid running when the parser did not produce a JS Program (eg, non-ESTree processors)
    if (ast?.type && ast.type !== "Program") return {};
    if (isDeclarationFile(ctx.filename)) return {};
    const plan = planFor(
      ctx.options[0] ?? EMPTY_OPTIONS,
      getTypedParserServices(ctx) !== undefined,
    );
    const { target, delegates, mappedFeatureIds, beyondBaseline } = plan;
    const pendingDelegates: Array<{
      featureId: string;
      delegate: Delegate;
      report: Rule.ReportDescriptor;
    }> = [];
    const isErased = createErasedCheck(ctx);
    const claimedFeatures = new WeakMap<object, Set<string>>();
    const reportedFeatures = new WeakMap<Node, Set<string>>();

    function addFeature<N extends object>(
      featuresByNode: WeakMap<N, Set<string>>,
      node: N,
      featureId: string,
    ) {
      let features = featuresByNode.get(node);
      if (features?.has(featureId)) return false;
      if (!features) {
        features = new Set();
        featuresByNode.set(node, features);
      }
      features.add(featureId);
      return true;
    }

    function claimReference(reference: Node, featureId: string) {
      const node = stripChain(reference);
      if (node.type !== "Identifier" && node.type !== "MemberExpression") return;
      addFeature(claimedFeatures, node, featureId);
      if (node.type === "MemberExpression") {
        addFeature(claimedFeatures, node.property, featureId);
        claimReference(node.object, featureId);
      }
    }

    /** `Temporal.Now` is not a second use when `Temporal.Now.instant` is reported. */
    function isPartOfReport(reference: Rule.Node, featureId: string) {
      const { parent } = reference;
      return (
        parent?.type === "MemberExpression" &&
        parent.object === reference &&
        reportedFeatures.get(parent.property)?.has(featureId)
      );
    }

    if (process.env.BASELINE_DEBUG === "1") {
      // eslint-disable-next-line no-console
      console.log(
        `[baseline-js] resolvers=${listResolverPlugins().join(",")} entries=${delegates.length}`,
      );
    }

    const host = delegateHost(ctx);
    const delegateListeners = delegates.map(({ featureId, delegate, rule: delegateRule }) => {
      const delegateContext = {
        ...host,
        options: delegate.options ?? [],
        report(report: Rule.ReportDescriptor) {
          if ("node" in report && plan.ignoresNodeType(report.node.type)) return;
          if ("node" in report && isErased(report.node as Node)) return;
          pendingDelegates.push({ featureId, delegate, report });
        },
      };
      return delegateRule.create(delegateContext as unknown as Rule.RuleContext);
    });

    const descriptorListeners = buildListeners(ctx, {
      descriptors: plan.descriptors,
      typed: plan.typed,
      onMatch({ node, reference, descriptor }) {
        const { featureId } = descriptor;
        if (mappedFeatureIds.has(featureId)) {
          if (isPartOfReport(reference as Rule.Node, featureId)) return;
          claimReference(reference, featureId);
        }
        if (!beyondBaseline.has(descriptor)) return;
        if (plan.ignoresNodeType(node.type) || isErased(node)) return;
        if (!addFeature(reportedFeatures, node, descriptor.featureId)) return;

        ctx.report({
          node,
          message: baselineMessage(
            descriptor.featureId,
            target,
            descriptorSubject(descriptor),
            descriptor.compatKey,
          ),
        });
      },
    });

    function reportDelegates() {
      for (const { featureId, delegate, report } of pendingDelegates.splice(0)) {
        if ("node" in report) {
          if (claimedFeatures.get(delegateReference(report.node))?.has(featureId)) continue;
        }
        const name = delegate.subject ?? report.data?.name;
        const subject = name ? delegateSubject(String(name)) : undefined;
        const message = baselineMessage(featureId, target, subject, delegate.compatKey);
        if ("node" in report) ctx.report({ node: report.node, message });
        else ctx.report({ loc: report.loc, message });
      }
    }

    return combineListeners([
      ...delegateListeners,
      descriptorListeners,
      { "Program:exit": reportDelegates },
    ]);
  },
};

export default rule;
