import type { Rule } from "eslint";
import type { CallExpression, NewExpression } from "estree";
import { getConstantStringArg, isGlobalBaseNotShadowed } from "../../util/ast";

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "disallow one RegExp flag in literals and constant constructor arguments",
    },
    messages: { forbidden: "This RegExp flag is not allowed." },
    schema: [{ type: "string", minLength: 1, maxLength: 1 }],
  },
  create(context) {
    const flag = context.options[0] as string;

    function checkConstruction(node: CallExpression | NewExpression) {
      if (node.arguments.length < 2) return;
      if (!isGlobalBaseNotShadowed(context, node.callee, "RegExp", node)) return;
      if (getConstantStringArg(node, 1, context.sourceCode)?.includes(flag)) {
        context.report({ node, messageId: "forbidden" });
      }
    }

    return {
      Literal(node) {
        if ("regex" in node && node.regex.flags.includes(flag)) {
          context.report({ node, messageId: "forbidden" });
        }
      },
      CallExpression: checkConstruction,
      NewExpression: checkConstruction,
    };
  },
};

export default rule;
