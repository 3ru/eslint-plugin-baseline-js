/**
 * @fileoverview Mapping of web-features JavaScript feature IDs to delegate ESLint rules.
 */
import type { Delegate, SyntaxMapping } from "./types";

function selector(...selectors: string[]): Delegate {
  return { plugin: "core", rule: "no-restricted-syntax", options: selectors };
}

function key(compatKey: string, subject: string, delegate: Delegate): Delegate {
  return { ...delegate, compatKey, subject };
}

const FIELD = ":not([declare=true]) > ClassBody > PropertyDefinition:not([declare=true])";
// TypeScript can erase a field that has a type and no value.
// https://www.typescriptlang.org/tsconfig/#useDefineForClassFields
const PUBLIC_FIELD = `${FIELD}:matches([value], :not([typeAnnotation]))`;

const mapping: SyntaxMapping = {
  "nullish-coalescing": [{ plugin: "es-x", rule: "no-nullish-coalescing-operators" }],
  "logical-assignments": [{ plugin: "es-x", rule: "no-logical-assignment-operators" }],
  "top-level-await": [{ plugin: "es-x", rule: "no-top-level-await" }],
  "hashbang-comments": [{ plugin: "es-x", rule: "no-hashbang" }],
  "numeric-separators": [{ plugin: "es-x", rule: "no-numeric-separators" }],
  "weak-references": [{ plugin: "es-x", rule: "no-weakrefs" }],
  "arguments-callee": [{ plugin: "core", rule: "no-caller" }],
  with: [{ plugin: "core", rule: "no-with" }],
  "date-get-year-set-year": [{ plugin: "es-x", rule: "no-date-prototype-getyear-setyear" }],
  "escape-unescape": [{ plugin: "es-x", rule: "no-escape-unescape" }],
  "async-await": [{ plugin: "es-x", rule: "no-async-functions" }],
  "async-generators": [{ plugin: "es-x", rule: "no-async-iteration" }],
  "atomics-wait-async": [{ plugin: "es-x", rule: "no-atomics-waitasync" }],
  "atomics-pause": [{ plugin: "self", rule: "no-atomics-pause" }],
  bigint: [{ plugin: "es-x", rule: "no-bigint" }],
  "class-syntax": [
    { plugin: "es-x", rule: "no-classes" },
    key(
      "javascript.classes.public_class_fields",
      "Public class fields",
      selector(`${PUBLIC_FIELD}[static=false] > :not(PrivateIdentifier).key`),
    ),
    key(
      "javascript.classes.static.class_fields",
      "Static class fields",
      selector(`${PUBLIC_FIELD}[static=true] > :not(PrivateIdentifier).key`),
    ),
    key(
      "javascript.classes.static.initialization_blocks",
      "Static initialization blocks",
      selector("StaticBlock"),
    ),
    key(
      "javascript.classes.private_class_fields",
      "Private class fields",
      selector(`${FIELD} > PrivateIdentifier.key`),
    ),
    key(
      "javascript.classes.private_class_methods",
      "Private class methods",
      selector("MethodDefinition[value.type='FunctionExpression'] > PrivateIdentifier.key"),
    ),
    key("javascript.classes.private_class_fields_in", "Private name in `in`", {
      plugin: "es-x",
      rule: "no-private-in",
    }),
    key("javascript.operators.new_target", "new.target", { plugin: "es-x", rule: "no-new-target" }),
  ],
  destructuring: [{ plugin: "es-x", rule: "no-destructuring" }],
  exponentiation: [{ plugin: "es-x", rule: "no-exponential-operators" }],
  generators: [{ plugin: "es-x", rule: "no-generators" }],
  globalthis: [{ plugin: "es-x", rule: "no-global-this" }],
  "html-wrapper-methods": [{ plugin: "es-x", rule: "no-string-create-html-methods" }],
  "let-const": [{ plugin: "es-x", rule: "no-block-scoped-variables" }],
  "optional-catch-binding": [{ plugin: "es-x", rule: "no-optional-catch-binding" }],
  "proxy-reflect": [
    { plugin: "es-x", rule: "no-proxy" },
    { plugin: "es-x", rule: "no-reflect" },
  ],
  "shared-memory": [
    { plugin: "es-x", rule: "no-shared-array-buffer" },
    { plugin: "es-x", rule: "no-atomics" },
  ],
  spread: [
    { plugin: "es-x", rule: "no-spread-elements" },
    { plugin: "es-x", rule: "no-rest-spread-properties" },
  ],
  "template-literals": [{ plugin: "es-x", rule: "no-template-literals" }],
  "unicode-point-escapes": [{ plugin: "es-x", rule: "no-unicode-codepoint-escapes" }],
  bigint64array: [{ plugin: "self", rule: "no-bigint64array" }],
  "accessor-methods": [{ plugin: "es-x", rule: "no-legacy-object-prototype-accessor-methods" }],
  "date-to-gmt-string": [{ plugin: "es-x", rule: "no-date-prototype-togmtstring" }],
  "error-cause": [{ plugin: "es-x", rule: "no-error-cause" }],
  "is-error": [{ plugin: "es-x", rule: "no-error-iserror" }],
  "object-hasown": [{ plugin: "es-x", rule: "no-object-hasown" }],
  proto: [{ plugin: "core", rule: "no-proto" }],
  "transferable-arraybuffer": [{ plugin: "es-x", rule: "no-arraybuffer-prototype-transfer" }],
  "functions-caller-arguments": [{ plugin: "self", rule: "no-function-caller-arguments" }],
  "math-sum-precise": [{ plugin: "self", rule: "no-math-sum-precise" }],
  temporal: [{ plugin: "self", rule: "no-temporal" }],
  "object-object": [
    key("javascript.operators.optional_chaining", "Optional chaining", {
      plugin: "es-x",
      rule: "no-optional-chaining",
    }),
  ],
  functions: [
    key(
      "javascript.functions.arrow_functions",
      "Arrow functions",
      selector("ArrowFunctionExpression"),
    ),
    key(
      "javascript.functions.default_parameters",
      "Default parameters",
      selector(":function > AssignmentPattern.params, TSParameterProperty > AssignmentPattern"),
    ),
    key("javascript.functions.rest_parameters", "Rest parameters", {
      plugin: "es-x",
      rule: "no-rest-parameters",
    }),
    key(
      "javascript.functions.get.computed_property_names",
      "Computed getter names",
      selector("Property[kind='get'][computed=true] > .key"),
    ),
    key(
      "javascript.functions.set.computed_property_names",
      "Computed setter names",
      selector("Property[kind='set'][computed=true] > .key"),
    ),
    key(
      "javascript.grammar.trailing_commas.trailing_commas_in_functions",
      "Trailing commas in functions",
      { plugin: "es-x", rule: "no-trailing-function-commas" },
    ),
  ],
  "js-modules": [
    // TypeScript erases exported types and overload signatures. It compiles `export` in a namespace
    // to a property.
    selector(
      "Program > :matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ExportDefaultDeclaration):not([importKind='type'], [exportKind='type'], [declaration.type=/^TS(DeclareFunction|InterfaceDeclaration)$/])",
    ),
    key("javascript.operators.import", "Dynamic import", selector("ImportExpression")),
    key("javascript.operators.import_meta", "import.meta", {
      plugin: "es-x",
      rule: "no-import-meta",
    }),
    key(
      "javascript.operators.import_meta.resolve",
      "import.meta.resolve",
      selector(
        "CallExpression > MemberExpression.callee[object.type='MetaProperty'][object.meta.name='import'][computed=false][property.name='resolve']",
      ),
    ),
    key(
      "javascript.statements.export.namespace",
      "Namespace re-exports",
      selector("ExportAllDeclaration[exported][exportKind!='type']"),
    ),
    key(
      "javascript.statements.import.arbitrary_module_namespace_identifier_names",
      "String import names",
      selector("ImportSpecifier > Literal.imported"),
    ),
    key(
      "javascript.statements.export.arbitrary_module_namespace_identifier_names",
      "String export names",
      selector("ExportSpecifier > Literal.exported", "ExportAllDeclaration > Literal.exported"),
    ),
    key("javascript.statements.import.import_attributes", "Import attributes", {
      plugin: "self",
      rule: "import-attributes",
      options: [{ keyword: "with", exceptTypes: ["json", "css", "text"] }],
    }),
  ],
  "json-modules": [
    { plugin: "self", rule: "import-attributes", options: [{ keyword: "with", type: "json" }] },
    key(
      "javascript.grammar.trailing_commas.trailing_commas_in_dynamic_import",
      "Trailing commas in dynamic import",
      { plugin: "es-x", rule: "no-trailing-dynamic-import-commas" },
    ),
  ],
  "css-modules": [
    { plugin: "self", rule: "import-attributes", options: [{ keyword: "with", type: "css" }] },
  ],
  "text-modules": [
    { plugin: "self", rule: "import-attributes", options: [{ keyword: "with", type: "text" }] },
  ],
  "import-assertions": [
    { plugin: "self", rule: "import-attributes", options: [{ keyword: "assert" }] },
  ],
  "import-defer": [selector(":matches(ImportDeclaration, ImportExpression)[phase='defer']")],
  "explicit-resource-management": [
    key(
      "javascript.statements.using",
      "using declarations",
      selector("VariableDeclaration[kind='using']"),
    ),
    key(
      "javascript.statements.await_using",
      "await using declarations",
      selector("VariableDeclaration[kind='await using']"),
    ),
  ],
  regexp: [
    key("javascript.regular_expressions.lookbehind_assertion", "Lookbehind assertions", {
      plugin: "es-x",
      rule: "no-regexp-lookbehind-assertions",
    }),
    key("javascript.regular_expressions.named_capturing_group", "Named capture groups", {
      plugin: "es-x",
      rule: "no-regexp-named-capture-groups",
    }),
    key(
      "javascript.regular_expressions.named_capturing_group.duplicate_named_capturing_groups",
      "Duplicate named capture groups",
      { plugin: "es-x", rule: "no-regexp-duplicate-named-capturing-groups" },
    ),
    key(
      "javascript.regular_expressions.unicode_character_class_escape",
      "Unicode property escapes",
      { plugin: "es-x", rule: "no-regexp-unicode-property-escapes" },
    ),
    key("javascript.regular_expressions.modifier", "Regular expression modifiers", {
      plugin: "es-x",
      rule: "no-regexp-modifiers",
    }),
    // Only literals: code that must run in older engines picks the constructor's flags at runtime.
    key(
      "javascript.builtins.RegExp.unicode",
      "The RegExp u flag",
      selector("Literal[regex.flags=/u/]"),
    ),
    key(
      "javascript.builtins.RegExp.sticky",
      "The RegExp y flag",
      selector("Literal[regex.flags=/y/]"),
    ),
    key(
      "javascript.builtins.RegExp.dotAll",
      "The RegExp s flag",
      selector("Literal[regex.flags=/s/]"),
    ),
    key(
      "javascript.builtins.RegExp.hasIndices",
      "The RegExp d flag",
      selector("Literal[regex.flags=/d/]"),
    ),
    key(
      "javascript.builtins.RegExp.unicodeSets",
      "The RegExp v flag",
      selector("Literal[regex.flags=/v/]"),
    ),
  ],
  "json-raw": [
    key(
      "javascript.builtins.JSON.parse.reviver_parameter_context_argument",
      "The JSON.parse reviver context",
      { plugin: "es-x", rule: "no-json-parse-reviver-context-parameter" },
    ),
  ],
};

export default mapping;
