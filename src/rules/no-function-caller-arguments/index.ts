import type { Rule } from "eslint";
import type { Node } from "estree";
import { bindingOf, getStaticMemberName, isGlobalBaseNotShadowed, unwrap } from "../../util/ast";

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "disallow Function#caller and Function#arguments",
      url: "https://baselinejs.vercel.app/docs/config#standalone-rules",
    },
    messages: { forbidden: "Function.caller/Function.arguments are forbidden." },
    schema: [],
  },
  create(context) {
    function isFunctionObject(node: Node): boolean {
      const receiver = unwrap(node);
      switch (receiver.type) {
        case "FunctionExpression":
        case "ArrowFunctionExpression":
          return true;
        case "MemberExpression":
          return (
            getStaticMemberName(receiver, context.sourceCode) === "prototype" &&
            isGlobalBaseNotShadowed(context, receiver.object, "Function")
          );
        case "Identifier":
          break;
        default:
          return false;
      }

      const { variable, holder } = bindingOf(receiver, context.sourceCode);
      if (
        !variable ||
        holder === "object" ||
        variable.defs.length !== 1 ||
        variable.references.some((reference) => reference.isWrite() && !reference.init)
      )
        return false;
      const [definition] = variable.defs;
      if (definition.type === "FunctionName") return true;
      if (definition.type !== "Variable" || definition.node.id.type !== "Identifier") return false;
      const initializer = definition.node.init;
      return (
        initializer?.type === "FunctionExpression" ||
        initializer?.type === "ArrowFunctionExpression"
      );
    }
    return {
      MemberExpression(node) {
        if (node.computed || node.property.type !== "Identifier") return;
        const name = node.property.name;
        if (name !== "caller" && name !== "arguments") return;
        if (!isFunctionObject(node.object)) return;
        context.report({ node: node.property, messageId: "forbidden" });
      },
    };
  },
};

export default rule;
