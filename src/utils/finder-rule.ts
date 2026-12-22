import type { Rule } from "eslint";
import type { Node } from "estree";
import type { SyntaxFinder } from "../baseline/mapping/types";

type AnyFind = (...args: Parameters<NonNullable<SyntaxFinder["Program"]>>) => unknown;

/** A rule that reports what the finder returns for each node. */
export function createFinderRule(finder: SyntaxFinder): Rule.RuleModule {
  return {
    create(context) {
      const listeners: Record<string, (node: never) => void> = {};
      for (const [type, find] of Object.entries(finder)) {
        listeners[type] = (node) => {
          // SAFETY: ESLint calls the listener for `type` with nodes of that type.
          const found = (find as AnyFind)(node, context.sourceCode);
          if (found) context.report({ node: found as Node, message: "Found." });
        };
      }
      return listeners as Rule.RuleListener;
    },
  };
}
