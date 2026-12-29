import type { Rule, SourceCode } from "eslint";
import type {
  ExportAllDeclaration,
  ExportNamedDeclaration,
  ImportAttribute,
  ImportDeclaration,
  Node,
  ObjectExpression,
  Property,
} from "estree";
import {
  finalObjectProperty,
  getConstantString,
  getStaticPropertyName,
  spreadSource,
  unwrap,
} from "../../util/ast";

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

/** The attributes written in a dynamic request, including those copied from another literal. */
function* propertiesOf(object: ObjectExpression, sourceCode: SourceCode): Iterable<Property> {
  for (const entry of object.properties) {
    if (entry.type === "Property") yield entry;
    else {
      const spread = spreadSource(entry.argument, sourceCode);
      if (spread.type === "ObjectExpression") yield* propertiesOf(spread, sourceCode);
    }
  }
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
    const { sourceCode } = context;

    function checkAttribute(attribute: ImportAttribute | Property, name: string | null) {
      const moduleType = name === "type" ? getConstantString(attribute.value, sourceCode) : null;
      const matches =
        type === undefined
          ? moduleType === null || !exceptTypes.includes(moduleType)
          : moduleType === type;
      if (matches) context.report({ node: attribute as Node, messageId: "forbidden" });
    }

    function checkDeclaration(
      request: ImportDeclaration | ExportNamedDeclaration | ExportAllDeclaration,
    ) {
      if (!request.source || !request.attributes?.length) return;
      if (sourceCode.getTokenAfter(request.source)?.value !== keyword) return;
      for (const attribute of request.attributes) {
        checkAttribute(attribute, getStaticPropertyName(attribute.key, false, sourceCode));
      }
    }

    return {
      ...(!dynamicOnly && {
        ImportDeclaration: checkDeclaration,
        ExportNamedDeclaration: checkDeclaration,
        ExportAllDeclaration: checkDeclaration,
      }),
      ImportExpression({ options }) {
        const request = options && unwrap(options);
        if (request?.type !== "ObjectExpression") return;
        const option = finalObjectProperty(request, keyword, sourceCode);
        const attributes = option && unwrap(option.value);
        if (attributes?.type !== "ObjectExpression") return;

        const exactType = keyword === "with" && finalObjectProperty(attributes, "type", sourceCode);
        if (exactType) checkAttribute(exactType, "type");
        if (type !== undefined) return;

        // A spread can change the type without removing the key. In that case report an
        // ordinary attribute at the last explicit type, just as for `type: variable`.
        const others = new Map<string | Property, Property>();
        for (const entry of propertiesOf(attributes, sourceCode)) {
          const name = getStaticPropertyName(unwrap(entry.key), entry.computed, sourceCode);
          // A prototype setter in an object literal does not create an enumerable attribute.
          if (
            name === "__proto__" &&
            !entry.computed &&
            !entry.shorthand &&
            !entry.method &&
            entry.kind === "init"
          )
            continue;
          if (!exactType || name !== "type") others.set(name ?? entry, entry);
        }
        for (const entry of others.values()) checkAttribute(entry, null);
      },
    };
  },
};

export default rule;
