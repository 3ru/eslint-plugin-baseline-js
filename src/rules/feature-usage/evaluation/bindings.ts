import type { Scope } from "eslint";
import type { Identifier, Node } from "estree";
import { unwrap } from "../../../util/ast";
import { entryOf } from "../memoize";
import type { Machine } from "./machine";
import { AbstractObject, type Arguments, type Thing, type Value } from "./objects";
import { Cell, union, unseen } from "./state";
import { isAmbient } from "./syntax";

/** Owns the variable that each name stands for. */
export class Bindings {
  private readonly variables = new Map<Identifier, Scope.Variable>();
  private readonly declared = new Set<string>();

  constructor(private readonly machine: Machine) {
    for (const scope of machine.sourceCode.scopeManager.scopes) {
      for (const variable of scope.variables)
        for (const name of variable.identifiers) {
          this.variables.set(name, variable);
          this.declared.add(variable.name);
        }
      for (const { identifier, resolved } of scope.references)
        if (resolved) this.variables.set(identifier as Identifier, resolved);
    }
  }

  /** The variable that the file defines under a name. */
  definedBy(node: Identifier): Scope.Variable | undefined {
    const variable = this.variables.get(node);
    return variable?.defs.length ? variable : undefined;
  }

  isDeclared(name: string): boolean {
    return this.declared.has(name);
  }

  /** What a variable holds in the current activation, or in the outer one that has the variable. */
  cellOf(variable: Scope.Variable): Cell<Thing> {
    const { frames } = this.machine;
    const { variableScope } = variable.scope;
    let owner = frames.current;
    while (owner.scope !== variableScope && owner.parent) owner = owner.parent;
    const scope = owner;
    return entryOf(
      owner.memory.variables,
      variable,
      () => new Cell(frames.within(scope, () => this.initialValue(variable))),
    );
  }

  /** What a binding holds before a statement writes it: nothing, if only a statement can. */
  private initialValue({ defs: [definition] }: Scope.Variable): Value {
    const { calls, heap, types } = this.machine;
    const { name, node, type } = definition;
    if (type === "FunctionName" && node.type === "FunctionDeclaration")
      return [calls.makeFunction(node)];
    const isWritten = type === "ClassName" || type === "Variable";
    if (isWritten && !isAmbient(node) && !isAmbient(definition.parent)) return [];
    return [heap.adopt(new AbstractObject({ type: () => types.typeAt(name) }))];
  }

  read(node: Identifier): Value {
    const { heap, members, realm } = this.machine;
    if (node.name === "undefined") return [undefined];
    const variable = this.variables.get(node);
    if (!variable?.defs.length)
      return variable && variable.scope.type !== "global"
        ? [unseen]
        : members.read([realm.globalObject], node.name, node);
    const { holds } = this.cellOf(variable);
    return holds.length ? holds : [heap.typed(node)];
  }

  /** Writes every variable that a declaration declares. */
  declare(node: Node, value: Value): void {
    for (const variable of this.machine.sourceCode.scopeManager.getDeclaredVariables(node))
      this.machine.state.write(this.cellOf(variable), value);
  }

  /** Assigns to a binding pattern or to the target of an assignment. */
  bind(target: Node, value: Value): void {
    const { expressions, frames, heap, members, model, realm, state } = this.machine;
    this.machine.spend(1);
    const node = unwrap(target);
    switch (node.type) {
      case "Identifier": {
        const variable = this.definedBy(node);
        if (variable) state.write(this.cellOf(variable), value);
        else members.assign([realm.globalObject], node.name, value, node);
        break;
      }
      case "MemberExpression": {
        const isSuper = node.object.type === "Super";
        const object = isSuper ? frames.current.self : expressions.evaluate(node.object);
        for (const key of members.keysOf(node)) members.assign(object, key, value, node);
        break;
      }
      case "AssignmentPattern": {
        const given = value.filter((item) => item !== undefined);
        const isMissing = given.length < value.length;
        this.bind(node.left, isMissing ? union([given, expressions.evaluate(node.right)]) : value);
        break;
      }
      case "ArrayPattern":
        for (const [index, element] of node.elements.entries()) {
          if (element?.type === "RestElement")
            this.bind(element.argument, [heap.typed(element.argument)]);
          else if (element) this.bind(element, heap.elementAt(value, index, element));
        }
        break;
      case "ObjectPattern":
        for (const property of node.properties) {
          if (property.type === "RestElement") {
            const rest = heap.make(property, {});
            model.copy(rest, value, "define", property);
            this.bind(property.argument, [rest]);
            continue;
          }
          const at =
            property.value.type === "AssignmentPattern" ? property.value.left : property.value;
          const keys = members.keysOf(property);
          const values = keys.map((key) => members.read(value, key, property, at));
          this.bind(property.value, keys.length ? union(values) : [heap.typed(at)]);
        }
        break;
      default:
        if ("parameter" in node) this.bind(node.parameter as Node, value);
        else expressions.evaluate(node);
    }
  }

  bindParameters(parameters: readonly Node[], args: Arguments): void {
    parameters.filter(isNotThis).forEach((parameter, index) => {
      this.bindParameter(parameter, index, args);
    });
  }

  private bindParameter(parameter: Node, index: number, { values, open }: Arguments): void {
    const { heap } = this.machine;
    if (parameter.type === "RestElement") {
      const { argument } = parameter;
      const rest = open ? heap.typed(argument) : heap.makeArray(parameter, values.slice(index));
      this.bind(argument, [rest]);
    } else if (index < values.length || !open) this.bind(parameter, values[index] ?? [undefined]);
    else {
      const named = parameter.type === "AssignmentPattern" ? parameter.left : parameter;
      this.bind(parameter, [heap.typed(named)]);
    }
  }
}

/** TypeScript declares the type of `this` as a first parameter. */
function isNotThis(parameter: Node): boolean {
  return parameter.type !== "Identifier" || parameter.name !== "this";
}
