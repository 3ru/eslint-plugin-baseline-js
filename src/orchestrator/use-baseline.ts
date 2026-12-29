import type { AST, Rule, SourceCode } from "eslint";
import type { Node } from "estree";
import type { Delegate } from "../baseline/mapping/types";
import { RULE_SCHEMA } from "../config";
import { buildListeners } from "../rules/feature-usage/builder";
import {
  errorsWithSameOptions,
  matchGlobalReference,
  matchPatternProperty,
  receiverOf,
  superclassOf,
} from "../rules/feature-usage/detectors/safe-core";
import { once } from "../rules/feature-usage/memoize";
import { createMemberResolver } from "../rules/feature-usage/typed-members";
import { getGlobalPath, getValueSource, isMemberUse, isOnlyTested, unwrap } from "../util/ast";
import { createErasedCheck, isDeclarationFile } from "../util/erased-code";
import { getTypedParserServices } from "../util/typed-parser-services";
import { combineListeners } from "../utils/listeners";
import { baselineMessage, delegateSubject, descriptorSubject } from "./messages";
import { planFor } from "./plan";

/** The global or the member that a delegate reports, also as the callee of a reported call. */
function delegateReference(reported: Node): Node {
  const node = unwrap(reported);
  const isCall = node.type === "CallExpression" || node.type === "NewExpression";
  return isCall ? unwrap(node.callee) : node;
}

/** The token that a rule reports by its location alone. */
function tokenAt(
  loc: AST.SourceLocation | AST.SourceLocation["start"],
  sourceCode: SourceCode,
): AST.Token | null {
  const start = "start" in loc ? loc.start : loc;
  return sourceCode.getTokenByRangeStart(sourceCode.getIndexFromLoc(start));
}

function delegateHost(ctx: Rule.RuleContext, typed: boolean) {
  // SAFETY: ESLint 9 and 10 expose different subsets of these fields.
  const { settings, parserOptions, parserServices, languageOptions } = ctx as unknown as {
    readonly settings?: unknown;
    readonly parserOptions?: object;
    readonly parserServices?: unknown;
    readonly languageOptions?: { readonly parserOptions?: object };
  };
  // Some parsers expose a program without a working checker or node map. Let
  // es-x take its JavaScript path without mutating the host's parser services.
  const incomplete = !typed && ctx.sourceCode.parserServices?.program;
  const sourceCode: SourceCode = incomplete
    ? Object.create(ctx.sourceCode, {
        parserServices: { value: { ...ctx.sourceCode.parserServices, program: null } },
        getScope: { value: ctx.sourceCode.getScope.bind(ctx.sourceCode) },
      })
    : ctx.sourceCode;
  // An ES-X rule reports only syntax that the configured ECMAScript version lacks.
  const ecmaVersion = 3;
  return {
    filename: ctx.filename,
    sourceCode,
    settings,
    parserServices: incomplete
      ? sourceCode.parserServices
      : (parserServices ?? sourceCode.parserServices),
    parserOptions: { ...parserOptions, ecmaVersion },
    languageOptions: {
      ...languageOptions,
      ecmaVersion,
      parserOptions: { ...languageOptions?.parserOptions, ecmaVersion },
    },
  };
}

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
    const services = getTypedParserServices(ctx);
    const plan = planFor(ctx.options[0] ?? {}, services !== undefined);
    const { target, delegates, mappedFeatureIds, reported } = plan;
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
      const node = unwrap(reference);
      if (node.type === "MemberExpression") addFeature(claimedFeatures, node.property, featureId);
      else if (node.type === "Property") addFeature(claimedFeatures, node.key, featureId);
      else if (node.type !== "Identifier" && node.type !== "Super") return;
      addFeature(claimedFeatures, node, featureId);
      const receiver = receiverOf(node);
      if (receiver) claimReference(receiver, featureId);
    }

    function queueReport(featureId: string, delegate: Delegate, report: Rule.ReportDescriptor) {
      const place = "node" in report ? report.node : tokenAt(report.loc, sourceCode);
      if (place && plan.ignoresNodeType(place.type)) return;
      if ("node" in report) {
        const node = report.node as Node;
        if (isErased(node) || isOnlyTested(node)) return;
      }
      pendingDelegates.push({ featureId, delegate, report });
    }

    const host = delegateHost(ctx, services !== undefined);
    const delegateListeners = delegates.map(({ featureId, delegate, rule: delegateRule }) => {
      const delegateContext = {
        ...host,
        options: delegate.options ?? [],
        report(report: Rule.ReportDescriptor) {
          queueReport(featureId, delegate, report);
        },
      };
      return delegateRule.create(delegateContext as unknown as Rule.RuleContext);
    });
    const resolver = once(() => createMemberResolver(sourceCode, services, plan.descriptors));
    if (services && plan.prototypes)
      delegateListeners.push(plan.prototypes.create(ctx, services, resolver, queueReport));

    const descriptorListeners = buildListeners(ctx, {
      descriptors: plan.descriptors,
      typed: plan.typed && services ? { ...plan.typed, services, resolver: resolver() } : undefined,
      onMatch({ node, reference, descriptor, isAlias, isOneOfSeveral, calledWithoutNew }) {
        const checksCause = descriptor.featureId === "error-cause";
        if (checksCause || mappedFeatureIds.has(descriptor.featureId)) {
          // Most delegates report the global where the alias reads it. Error cause depends
          // on the arguments of each invocation, so a read alone gets no report.
          if (isAlias && !checksCause) return;
          claimReference(reference, descriptor.featureId);
        }
        if (!reported.has(descriptor)) return;
        if (plan.ignoresNodeType(node.type) || isErased(node)) return;
        // The call is visited before its callee. A report for an option also covers the
        // method of the same feature, whose report would point at the property.
        const use =
          descriptor.kind === "callMemberWithArgs" && reference.type === "MemberExpression"
            ? reference.property
            : node;
        if (!addFeature(reportedFeatures, use, descriptor.featureId)) return;

        ctx.report({
          node,
          message: baselineMessage(
            descriptor.featureId,
            target,
            reference.type === "Super"
              ? undefined
              : descriptorSubject(descriptor, isOneOfSeveral, calledWithoutNew),
            descriptor.compatKey,
          ),
        });
      },
    });

    /** A delegate can see the original name even when the file installs a replacement. */
    function skipsGlobal(reference: Node, name: string): boolean {
      const match =
        reference.type === "Property"
          ? matchPatternProperty(sourceCode, reference as Rule.Node & typeof reference, name)
          : matchGlobalReference(sourceCode, reference, name);
      if (!match?.path) return false;
      return !isMemberUse(reference, () => false) || resolver().isReplaced(match.path.reads);
    }

    /** no-error-cause reports a whole construction or super() without naming the constructor. */
    function skipsErrorCause(reference: Node) {
      const callee =
        reference.type === "Super" ? superclassOf(sourceCode, reference, true) : reference;
      if (!callee) return true;
      const path = getGlobalPath(getValueSource(callee, sourceCode), sourceCode);
      return (
        path &&
        resolver().isReplaced(path.reads, {
          checkArguments: true,
          equivalentGlobals: errorsWithSameOptions(path),
        })
      );
    }

    function reportDelegates() {
      for (const { featureId, delegate, report } of pendingDelegates.splice(0)) {
        if ("node" in report) {
          const reference = delegateReference(report.node as Node);
          if (claimedFeatures.get(reference)?.has(featureId)) continue;
          if (featureId === "error-cause") {
            if (skipsErrorCause(reference)) continue;
            // es-x can reach the same construction from several assignments to its alias.
            addFeature(claimedFeatures, reference, featureId);
          }
          if (
            !delegate.find &&
            delegate.plugin === "es-x" &&
            !delegate.checksPrototype &&
            typeof report.data?.name === "string" &&
            skipsGlobal(reference, report.data.name)
          )
            continue;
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
