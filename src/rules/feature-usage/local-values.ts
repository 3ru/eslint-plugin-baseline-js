import type { Scope, SourceCode } from "eslint";
import type { CallExpression, Node } from "estree";
import { objectHasKey } from "../../util/ast";

export function createCopySourceResolver(
  sourceCode: SourceCode,
  isObjectAssign: (call: CallExpression) => boolean,
) {
  const references = new Map<
    Scope.Scope,
    Map<Scope.Reference["identifier"], Scope.Variable | null>
  >();
  const bindings = new Map<Scope.Variable, Node | undefined>();

  function inspect(variable: Scope.Variable): Node | undefined {
    const [def] = variable.defs;
    if (variable.defs.length !== 1) return;
    if (def.type === "FunctionName") {
      if (!variable.references.some((ref) => ref.isWrite())) return def.node;
      return;
    }
    if (def.type !== "Variable" || def.node.id.type !== "Identifier" || !def.node.init) return;
    return def.parent.kind === "const" ? def.node.init : undefined;
  }

  function initializer(node: Node): Node | undefined {
    if (node.type !== "Identifier") return node;
    const scope = sourceCode.getScope(node);
    let locals = references.get(scope);
    if (!locals) {
      locals = new Map(scope.references.map((ref) => [ref.identifier, ref.resolved]));
      references.set(scope, locals);
    }
    const variable = locals.get(node);
    if (!variable) return;
    if (!bindings.has(variable)) bindings.set(variable, inspect(variable));
    return bindings.get(variable);
  }

  function lastSpread(node: Node | null | undefined) {
    if (node?.type !== "ObjectExpression" || objectHasKey(node, "__proto__")) return;
    const last = node.properties[node.properties.length - 1];
    return last?.type === "SpreadElement" ? last.argument : undefined;
  }

  function lastSource(receiver: Node): Node | undefined {
    const value = initializer(receiver);
    if (value?.type !== "CallExpression") return lastSpread(value);
    if (value.arguments.some((argument) => argument.type === "SpreadElement")) return;
    if (isObjectAssign(value)) {
      const [target, ...sources] = value.arguments;
      const object = target && initializer(target);
      if (object?.type === "ObjectExpression" && !objectHasKey(object, "__proto__"))
        return sources[sources.length - 1];
      return;
    }
    const fn = initializer(value.callee);
    if (
      fn?.type !== "FunctionDeclaration" &&
      fn?.type !== "ArrowFunctionExpression" &&
      fn?.type !== "FunctionExpression"
    )
      return;
    let result: Node = fn.body;
    if (result.type === "BlockStatement") {
      const [statement] = result.body;
      if (result.body.length !== 1 || statement?.type !== "ReturnStatement" || !statement.argument)
        return;
      result = statement.argument;
    }
    const source = lastSpread(result);
    if (source?.type !== "Identifier") return;
    const index = fn.params.findIndex(
      (param) => param.type === "Identifier" && param.name === source.name,
    );
    return value.arguments[index];
  }

  return function copySource(receiver: Node): Node | undefined {
    const source = lastSource(receiver);
    if (!source) return;
    const value = initializer(source);
    return !value || value.type === "ObjectExpression" ? source : value;
  };
}
