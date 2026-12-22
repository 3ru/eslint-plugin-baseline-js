import type { Rule } from "eslint";
import type {
  ExportAllDeclaration,
  ExportNamedDeclaration,
  ImportAttribute,
  ImportDeclaration,
  Node,
} from "estree";
import { finalObjectProperty } from "../../util/ast";

type ModuleRequest = (ImportDeclaration | ExportNamedDeclaration | ExportAllDeclaration) & {
  importKind?: "type" | "value";
  exportKind?: "type" | "value";
};

interface Options {
  /** `assert` is the withdrawn import assertions syntax. */
  keyword: "with" | "assert";
  /** Limits the reports to one module type, such as `json`. */
  type?: string;
  /** Leaves out the module types that have a feature of their own. */
  exceptTypes?: readonly string[];
}

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "disallow attributes on module requests" },
    messages: { forbidden: "Attributes on module requests are not allowed." },
    schema: [
      {
        type: "object",
        properties: {
          keyword: { enum: ["with", "assert"] },
          type: { type: "string" },
          exceptTypes: { type: "array", items: { type: "string" } },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { keyword, type, exceptTypes = [] } = context.options[0] as Options;

    function matches(moduleType: unknown) {
      return type === undefined ? !exceptTypes.includes(String(moduleType)) : moduleType === type;
    }

    function report(node: Node | ImportAttribute) {
      context.report({ node: node as Node, messageId: "forbidden" });
    }

    function checkDeclaration(request: ModuleRequest) {
      if (!request.source || !request.attributes?.length) return;
      if (request.importKind === "type" || request.exportKind === "type") return;
      if (context.sourceCode.getTokenAfter(request.source)?.value !== keyword) return;
      for (const attribute of request.attributes) {
        const { key, value } = attribute;
        const name = key.type === "Identifier" ? key.name : key.value;
        if (matches(name === "type" ? value.value : undefined)) report(attribute);
      }
    }

    return {
      ImportDeclaration: checkDeclaration,
      ExportNamedDeclaration: checkDeclaration,
      ExportAllDeclaration: checkDeclaration,
      ImportExpression({ options }) {
        if (options?.type !== "ObjectExpression") return;
        const attributes = finalObjectProperty(options, keyword);
        if (attributes?.value.type !== "ObjectExpression") return;
        const value = finalObjectProperty(attributes.value, "type")?.value;
        if (matches(value?.type === "Literal" ? value.value : undefined)) report(attributes);
      },
    };
  },
};

export default rule;
