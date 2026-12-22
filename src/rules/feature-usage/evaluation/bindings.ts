import type { Scope } from "eslint";
import type { Identifier, Node } from "estree";
import { unwrap } from "../../../util/ast";
import type { Child } from "../source-index";
import type { Machine } from "./machine";
import { AbstractObject, type Arguments, type Thing, type Value } from "./objects";
import { Cell, union, unseen } from "./state";
import { type FunctionNode, isAmbient, parametersOf } from "./syntax";

/** Owns what each variable holds. */
export class Bindings {
  /** The variables that a statement can write again. */
  private readonly changeable = new Set<Cell<Thing>>();

  constructor(private readonly machine: Machine) {}

  isDeclared(name: string): boolean {
    return this.machine.sourceCode.scopeManager.scopes.some(
      ({ set }) => (set.get(name)?.defs.length ?? 0) > 0,
    );
  }

  /** Makes every variable unknown that a statement can write again. */
  forget(): void {
    for (const cell of this.changeable) this.machine.state.write(cell, [unseen]);
  }

  /** What a variable holds in the current activation, or in the outer one that has the variable. */
  cellOf(variable: Scope.Variable): Cell<Thing> {
    const { frames } = this.machine;
    const { variableScope } = variable.scope;
    let owner = frames.current;
    while (owner.scope !== variableScope && owner.parent) owner = owner.parent;
    const known = owner.memory.variables.get(variable);
    if (known) return known;
    const cell = new Cell<Thing>([]);
    owner.memory.variables.set(variable, cell);
    if (variable.references.some((reference) => reference.isWrite() && !reference.init))
      this.changeable.add(cell);
    frames.within(owner, () => this.initialize(variable, cell));
    return cell;
  }

  /** Gives a variable what it holds before a statement of the region writes it. */
  private initialize(variable: Scope.Variable, cell: Cell<Thing>): void {
    const [definition] = variable.defs;
    const { calls, classes, expressions, heap, region, state, types } = this.machine;
    const { name, node, type } = definition;
    if (type === "FunctionName" && node.type === "FunctionDeclaration") {
      cell.holds = [calls.makeFunction(node)];
      return;
    }
    const isMade = type === "ClassName" || type === "Variable";
    if (!isMade || isAmbient(node) || isAmbient(definition.parent)) {
      cell.holds = [heap.adopt(new AbstractObject({ type: () => types.typeAt(name) }))];
      return;
    }
    if (region.has(node)) return;
    const loop = (definition.parent as Child | null)?.parent.type ?? "";
    if (type === "Variable" && !node.init && !/^For(?:In|Of)/.test(loop)) cell.holds = [undefined];
    else if (this.changeable.has(cell)) cell.holds = [unseen];
    else if (type === "ClassName") state.apart(() => classes.evaluate(node));
    else if (node.init)
      state.apart(() => {
        this.bind(
          node.id,
          expressions.assertType(expressions.evaluate(node.init as Node), node.id),
        );
        if (region.isOpen(variable)) for (const thing of cell.holds) heap.blur(thing);
      });
  }

  read(node: Identifier): Value {
    const { heap, members, realm } = this.machine;
    if (node.name === "undefined") return [undefined];
    if (node.name === "arguments") return [unseen];
    const variable = this.machine.index.variableOf(node);
    if (!variable) return members.read([realm.globalObject], node.name, node);
    const { holds } = this.cellOf(variable);
    if (this.changeable.has(this.cellOf(variable)) && this.machine.region.isOpen(variable))
      return union([holds, [unseen]]);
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
        const variable = this.machine.index.variableOf(node);
        if (variable) state.write(this.cellOf(variable), value);
        else members.assign([realm.globalObject], node.name, value, node);
        break;
      }
      case "MemberExpression": {
        const isSuper = node.object.type === "Super";
        const object = isSuper ? frames.current.self : expressions.evaluate(node.object);
        const keys = members.keysOf(node);
        model.each(keys, (key) => members.assign(object, key, value, node));
        // A value that the file does not make can be the platform's own member.
        if (!keys.length && value.some((item) => !this.machine.calls.isClosure(item)))
          model.each(object, model.changeAny);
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

  bindParameters(node: FunctionNode, args: Arguments): void {
    parametersOf(node).forEach((parameter, index) => {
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
