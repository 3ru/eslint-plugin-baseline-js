import type { Rule } from "eslint";
import { isGlobalBaseNotShadowed, mayReadGlobal } from "../../util/ast";

// TODO(spec-tracking)
// - Track proposal status; adjust behavior when standardized/renamed.
// - Consider alias detection (e.g., const a = Atomics.pause; a()).

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "disallow Atomics.pause() usage",
      url: "https://baselinejs.vercel.app/docs/config#standalone-rules",
    },
    messages: { forbidden: "Atomics.pause is not allowed." },
    schema: [],
  },
  create(context) {
    if (!mayReadGlobal(context.sourceCode, "Atomics")) return {};
    return {
      MemberExpression(node) {
        const { property } = node;
        if (node.computed || property.type !== "Identifier" || property.name !== "pause") return;
        if (!isGlobalBaseNotShadowed(context, node.object, "Atomics")) return;
        context.report({ node: property, messageId: "forbidden" });
      },
    };
  },
};

export default rule;
