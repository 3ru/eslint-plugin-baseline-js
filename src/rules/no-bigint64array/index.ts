import type { Rule } from "eslint";
import type { Node } from "estree";
import { getCalleeName, isGlobalBaseNotShadowed, mayReadGlobal } from "../../util/ast";

// TODO(improve-detection)
// - Detect aliasing: const C = BigInt64Array; new C(); (needs reference tracking)
// - Consider using @eslint-community/eslint-utils ReferenceTracker for robust global lookups.

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "disallow BigInt64Array/BigUint64Array usage",
      url: "https://baselinejs.vercel.app/docs/config#standalone-rules",
    },
    messages: { forbidden: "BigInt64Array/BigUint64Array are not allowed." },
    schema: [],
  },
  create(context) {
    const names = ["BigInt64Array", "BigUint64Array"].filter((name) =>
      mayReadGlobal(context.sourceCode, name),
    );
    if (names.length === 0) return {};

    function check(node: Node) {
      const name = getCalleeName(node, context.sourceCode);
      if (name === null || !names.includes(name)) return;
      if (!isGlobalBaseNotShadowed(context, node, name)) return;
      context.report({ node, messageId: "forbidden", data: { name } });
    }
    return {
      NewExpression: ({ callee }) => check(callee),
      CallExpression: ({ callee }) => check(callee),
      MemberExpression: ({ object }) => check(object),
    };
  },
};

export default rule;
