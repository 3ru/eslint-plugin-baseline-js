import type { Rule } from "eslint";
import type { MemberExpression, Node } from "estree";
import { isGlobalBaseNotShadowed, mayReadGlobal, unwrap } from "../../util/ast";

// TODO(improve-detection)
// - Detect deeper aliasing: const T = Temporal; T.Now.instant().
// - Consider ReferenceTracker to follow global Temporal across scopes.
// - Expand coverage to key namespaces (PlainDate, ZonedDateTime, Duration, etc.).

function isMemberOfTemporal(context: Rule.RuleContext, node: MemberExpression): boolean {
  return isGlobalBaseNotShadowed(context, node.object, "Temporal");
}

/** Whether the rule reports the namespace in a path such as `Temporal.Duration.prototype.add`. */
export function startsAtTemporal(context: Rule.RuleContext, path: Node): boolean {
  let node = unwrap(path);
  while (node.type === "MemberExpression") {
    if (isMemberOfTemporal(context, node)) return true;
    node = unwrap(node.object);
  }
  return false;
}

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "disallow Temporal API usage",
      url: "https://baselinejs.vercel.app/docs/config#standalone-rules",
    },
    messages: { forbidden: "Temporal API usage is not allowed." },
    schema: [],
  },
  create(context) {
    if (!mayReadGlobal(context.sourceCode, "Temporal")) return {};
    function report(node: Node) {
      context.report({ node, messageId: "forbidden" });
    }
    return {
      MemberExpression(node) {
        const parent = node.parent;
        if (parent.type === "NewExpression" && parent.callee === node) return;
        if (isMemberOfTemporal(context, node)) report(node.object);
      },
      NewExpression(node) {
        const callee = node.callee;
        if (callee.type === "Identifier") {
          if (isGlobalBaseNotShadowed(context, callee, "Temporal")) {
            report(callee);
          }
          return;
        }
        if (
          callee.type === "MemberExpression" &&
          isGlobalBaseNotShadowed(context, callee.object, "Temporal")
        ) {
          report(callee.object);
        }
      },
    };
  },
};

export default rule;
