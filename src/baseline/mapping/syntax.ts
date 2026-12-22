/**
 * @fileoverview Mapping of web-features JavaScript feature IDs to the rules and node checks that
 * find them.
 */
import type { AST, Rule, SourceCode } from "eslint";
import type {
  FunctionDeclaration,
  FunctionExpression,
  Literal,
  MetaProperty,
  ModuleDeclaration,
  Node,
  PropertyDefinition,
} from "estree";
import type { Delegate, StatusSource, SyntaxFinder, SyntaxMapping } from "./types";

type WithParent<T extends Node> = T & Rule.NodeParentExtension;

function key(
  compatKey: string,
  subject: string,
  delegate: Delegate,
  coveredBy?: StatusSource,
): Delegate {
  return { ...delegate, compatKey, subject, coveredBy };
}

function find(finder: SyntaxFinder): Delegate {
  return { find: finder };
}

/**
 * TypeScript can erase a field that has a type and no value.
 * https://www.typescriptlang.org/tsconfig/#useDefineForClassFields
 */
function isPublicField(field: PropertyDefinition & { typeAnnotation?: object }): boolean {
  return field.key.type !== "PrivateIdentifier" && Boolean(field.value || !field.typeAnnotation);
}

const OWNERS_OF_DEFAULTS: ReadonlySet<string> = new Set([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
  "TSParameterProperty",
]);

/** Engines without block-level functions accept one in sloppy code and reject it in strict code. */
function strictBlockFunction(
  declaration: WithParent<FunctionDeclaration>,
  sourceCode: SourceCode,
): Node | false {
  const { parent: block } = declaration;
  return (
    block.type === "BlockStatement" &&
    !block.parent.type.includes("Function") &&
    sourceCode.getScope(block).isStrict &&
    declaration
  );
}

function isMethodValue({ parent }: WithParent<FunctionExpression>): boolean {
  return parent.type === "MethodDefinition" || (parent.type === "Property" && parent.method);
}

function trailingParameterComma(
  { params }: FunctionExpression,
  sourceCode: SourceCode,
): AST.Token | false {
  if (params.length === 0) return false;
  const token = sourceCode.getTokenAfter(params[params.length - 1]);
  return token?.value === "," && token;
}

/** U+2028 and U+2029 were valid in JSON strings before JavaScript strings accepted them. */
function lineSeparatorString(literal: WithParent<Literal>): Node | false {
  const parentType: string = literal.parent.type;
  return (
    typeof literal.value === "string" &&
    /[\u2028\u2029]/.test(literal.raw ?? "") &&
    parentType !== "JSXAttribute" &&
    literal
  );
}

/** TypeScript compiles `export` in a namespace to a property. */
function moduleStatement(statement: WithParent<ModuleDeclaration>): Node | false {
  return statement.parent.type === "Program" && statement;
}

/** The `import.meta.resolve` of a call, which has a newer key than `import.meta`. */
function importMetaResolve(meta: WithParent<MetaProperty>): Node | false {
  const { parent: member } = meta;
  return (
    meta.meta.name === "import" &&
    member.type === "MemberExpression" &&
    !member.computed &&
    member.property.type === "Identifier" &&
    member.property.name === "resolve" &&
    member.parent.type === "CallExpression" &&
    member.parent.callee === member &&
    member
  );
}

const MODULE_TYPES = ["json", "css", "text"] as const;

function moduleType(type: (typeof MODULE_TYPES)[number]): Delegate {
  return { plugin: "self", rule: "import-attributes", options: [{ keyword: "with", type }] };
}

function regexpFlag(flag: string): Delegate {
  return { plugin: "self", rule: "regexp-flag", options: [flag] };
}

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
      find({
        PropertyDefinition: (field) => isPublicField(field) && !field.static && field.key,
      }),
    ),
    key(
      "javascript.classes.static.class_fields",
      "Static class fields",
      find({
        PropertyDefinition: (field) => isPublicField(field) && field.static && field.key,
      }),
    ),
    key(
      "javascript.classes.static.initialization_blocks",
      "Static initialization blocks",
      find({ StaticBlock: (block) => block }),
    ),
    key(
      "javascript.classes.private_class_fields",
      "Private class fields",
      find({
        PropertyDefinition: ({ key: name }) => name.type === "PrivateIdentifier" && name,
      }),
    ),
    key(
      "javascript.classes.private_class_methods",
      "Private class methods",
      // An overload signature has another type of value.
      find({
        MethodDefinition: ({ key: name, value }) =>
          name.type === "PrivateIdentifier" && value.type === "FunctionExpression" && name,
      }),
    ),
    key("javascript.classes.private_class_fields_in", "Private name in `in`", {
      plugin: "es-x",
      rule: "no-private-in",
    }),
    key("javascript.operators.new_target", "new.target", { plugin: "es-x", rule: "no-new-target" }),
    key(
      "javascript.statements.class",
      "Class declarations",
      find({ ClassDeclaration: (declaration) => declaration }),
      { featureId: "class-syntax" },
    ),
  ],
  destructuring: [{ plugin: "es-x", rule: "no-destructuring" }],
  exponentiation: [{ plugin: "es-x", rule: "no-exponential-operators" }],
  generators: [
    { plugin: "es-x", rule: "no-generators" },
    key(
      "javascript.operators.generator_function.trailing_comma",
      "Trailing commas in generator expressions",
      find({
        FunctionExpression: (expression, sourceCode) =>
          expression.generator &&
          !isMethodValue(expression) &&
          trailingParameterComma(expression, sourceCode),
      }),
      {
        featureId: "functions",
        compatKey: "javascript.grammar.trailing_commas.trailing_commas_in_functions",
      },
    ),
  ],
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
      find({ ArrowFunctionExpression: (arrow) => arrow }),
    ),
    key(
      "javascript.functions.default_parameters",
      "Default parameters",
      find({
        AssignmentPattern: (parameter) =>
          OWNERS_OF_DEFAULTS.has(parameter.parent.type) && parameter,
      }),
    ),
    key("javascript.functions.rest_parameters", "Rest parameters", {
      plugin: "es-x",
      rule: "no-rest-parameters",
    }),
    key(
      "javascript.functions.get.computed_property_names",
      "Computed getter names",
      find({ Property: ({ kind, computed, key: name }) => kind === "get" && computed && name }),
    ),
    key(
      "javascript.functions.set.computed_property_names",
      "Computed setter names",
      find({ Property: ({ kind, computed, key: name }) => kind === "set" && computed && name }),
    ),
    key(
      "javascript.grammar.trailing_commas.trailing_commas_in_functions",
      "Trailing commas in functions",
      { plugin: "es-x", rule: "no-trailing-function-commas" },
    ),
    key(
      "javascript.functions.block_level_functions",
      "Functions in blocks",
      find({ FunctionDeclaration: strictBlockFunction }),
    ),
  ],
  "js-modules": [
    find({
      ImportDeclaration: moduleStatement,
      ExportNamedDeclaration: moduleStatement,
      ExportDefaultDeclaration: moduleStatement,
      ExportAllDeclaration: (statement) => !statement.exported && moduleStatement(statement),
    }),
    key(
      "javascript.operators.import",
      "Dynamic import",
      find({ ImportExpression: (request) => request }),
    ),
    key(
      "javascript.operators.import_meta",
      "import.meta",
      find({
        MetaProperty: (meta) => meta.meta.name === "import" && !importMetaResolve(meta) && meta,
      }),
    ),
    key(
      "javascript.operators.import_meta.resolve",
      "import.meta.resolve",
      find({ MetaProperty: importMetaResolve }),
    ),
    key(
      "javascript.statements.export.namespace",
      "Namespace re-exports",
      find({ ExportAllDeclaration: (statement) => statement.exported && statement }),
    ),
    key(
      "javascript.statements.import.arbitrary_module_namespace_identifier_names",
      "String import names",
      find({ ImportSpecifier: ({ imported }) => imported.type === "Literal" && imported }),
    ),
    key(
      "javascript.statements.export.arbitrary_module_namespace_identifier_names",
      "String export names",
      find({
        ExportSpecifier: ({ exported }) => exported.type === "Literal" && exported,
        ExportAllDeclaration: ({ exported }) => exported?.type === "Literal" && exported,
      }),
    ),
    key("javascript.statements.import.import_attributes", "Import attributes", {
      plugin: "self",
      rule: "import-attributes",
      options: [{ keyword: "with", exceptTypes: MODULE_TYPES }],
    }),
  ],
  "json-modules": [
    moduleType("json"),
    key(
      "javascript.grammar.trailing_commas.trailing_commas_in_dynamic_import",
      "Trailing commas in dynamic import",
      { plugin: "es-x", rule: "no-trailing-dynamic-import-commas" },
    ),
  ],
  "css-modules": [moduleType("css")],
  "text-modules": [moduleType("text")],
  "import-assertions": [
    { plugin: "self", rule: "import-attributes", options: [{ keyword: "assert" }] },
  ],
  "import-defer": [
    find({
      ImportDeclaration: (request: { phase?: string } & Node) =>
        request.phase === "defer" && request,
      ImportExpression: (request: { phase?: string } & Node) =>
        request.phase === "defer" && request,
    }),
  ],
  "explicit-resource-management": [
    key(
      "javascript.statements.using",
      "using declarations",
      find({ VariableDeclaration: (declaration) => declaration.kind === "using" && declaration }),
    ),
    key(
      "javascript.statements.await_using",
      "await using declarations",
      find({
        VariableDeclaration: (declaration) => declaration.kind === "await using" && declaration,
      }),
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
    key("javascript.builtins.RegExp.unicode", "The RegExp u flag", regexpFlag("u")),
    key("javascript.builtins.RegExp.sticky", "The RegExp y flag", regexpFlag("y")),
    key("javascript.builtins.RegExp.dotAll", "The RegExp s flag", regexpFlag("s")),
    key("javascript.builtins.RegExp.hasIndices", "The RegExp d flag", regexpFlag("d")),
    key("javascript.builtins.RegExp.unicodeSets", "The RegExp v flag", regexpFlag("v")),
  ],
  json: [
    key(
      "javascript.builtins.JSON.json_superset",
      "Line separators in strings",
      find({ Literal: lineSeparatorString }),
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
