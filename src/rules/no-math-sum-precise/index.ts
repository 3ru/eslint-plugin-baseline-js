import type { Rule } from "eslint";
import { isGlobalBaseNotShadowed, mayReadGlobal } from "../../util/ast";

// TODO(spec-tracking)
// - Track proposal status; adjust behavior when standardized/renamed.
// - Consider alias detection (e.g., const s = Math.sumPrecise; s()).

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "disallow Math.sumPrecise() usage",
      url: "https://baselinejs.vercel.app/docs/config#standalone-rules",
    },
    messages: { forbidden: "Math.sumPrecise is not allowed." },
    schema: [],
  },
  create(context) {
    if (!mayReadGlobal(context.sourceCode, "Math")) return {};
    return {
      MemberExpression(node) {
        const { property } = node;
        if (node.computed || property.type !== "Identifier" || property.name !== "sumPrecise")
          return;
        if (!isGlobalBaseNotShadowed(context, node.object, "Math")) return;
        context.report({ node: property, messageId: "forbidden" });
      },
    };
  },
};

export default rule;
