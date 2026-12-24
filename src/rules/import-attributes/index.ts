import type { Rule } from "eslint";
import type {
  ExportAllDeclaration,
  ExportNamedDeclaration,
  ImportAttribute,
  ImportDeclaration,
  Node,
  Property,
} from "estree";
import { finalObjectProperty, getStaticPropertyName } from "../../util/ast";

interface Options {
  /** `assert` is the withdrawn import assertions syntax. */
  keyword: "with" | "assert";
  /** Limits the reports to one module type, such as `json`. */
  type?: string;
  /** Leaves out the module types that have a feature of their own. */
  exceptTypes?: readonly string[];
  /** Limits the reports to `import()`. */
  dynamicOnly?: boolean;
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
          dynamicOnly: { type: "boolean" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { keyword, type, exceptTypes = [], dynamicOnly } = context.options[0] as Options;

    function checkAttribute(attribute: ImportAttribute | Property, name: string | null) {
      const { value } = attribute;
      const moduleType = name === "type" && value.type === "Literal" ? value.value : undefined;
      const matches =
        type === undefined ? !exceptTypes.includes(String(moduleType)) : moduleType === type;
      if (matches) context.report({ node: attribute as Node, messageId: "forbidden" });
    }

    function checkDeclaration(
      request: ImportDeclaration | ExportNamedDeclaration | ExportAllDeclaration,
    ) {
      if (!request.source || !request.attributes?.length) return;
      if (context.sourceCode.getTokenAfter(request.source)?.value !== keyword) return;
      for (const attribute of request.attributes) {
        checkAttribute(attribute, getStaticPropertyName(attribute.key, false, context.sourceCode));
      }
    }

    return {
      ...(!dynamicOnly && {
        ImportDeclaration: checkDeclaration,
        ExportNamedDeclaration: checkDeclaration,
        ExportAllDeclaration: checkDeclaration,
      }),
      ImportExpression({ options }) {
        if (options?.type !== "ObjectExpression") return;
        const attributes = finalObjectProperty(options, keyword)?.value;
        if (attributes?.type !== "ObjectExpression") return;
        for (const attribute of attributes.properties) {
          if (attribute.type !== "Property") continue;
          const { key, computed } = attribute;
          checkAttribute(attribute, getStaticPropertyName(key, computed, context.sourceCode));
        }
      },
    };
  },
};

export default rule;
