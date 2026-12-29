import type { Scope } from "eslint";
import type { AssignmentPattern, Identifier, Node } from "estree";
import { bindingOf, unwrap } from "../../../util/ast";
import { entryOf } from "../memoize";
import type { Child } from "../source-index";
import { isIn } from "./effects";
import type { Memory } from "./frames";
import type { Machine } from "./machine";
import { AbstractObject, type Arguments, type Thing, type Value } from "./objects";
import { eachKey, type Keys, present } from "./operation";
import { truthOf } from "./operators";
import { Cell, Condition, union, unseen } from "./state";
import { definitionOf, type FunctionNode, isAmbient, parametersOf } from "./syntax";

/** The global names that no program can give another value. */
const constants: ReadonlyMap<string, undefined | number> = new Map([
  ["undefined", undefined],
  ["NaN", Number.NaN],
  ["Infinity", Number.POSITIVE_INFINITY],
]);

/** Owns what each variable holds. */
export class Bindings {
  /** The variables that a statement can write again. */
  private readonly changeable = new Map<Cell<Thing>, Scope.Variable>();
  private readonly conditions = new Map<Cell<Thing>, Condition>();
  /** Everything that is not a constant. An `eval` can write it. */
  private readonly assignable = new Set<Cell<Thing>>();
  private hasEval = false;

  constructor(private readonly machine: Machine) {}

  isDeclared(name: string): boolean {
    return this.machine.sourceCode.scopeManager.scopes.some(
      ({ set }) => (set.get(name)?.defs.length ?? 0) > 0,
    );
  }

  /** Makes every variable unknown that some code can write. */
  forget(code: readonly Node[]): void {
    for (const [cell, { references }] of this.changeable)
      if (references.some((it) => it.isWrite() && isIn(code, it.identifier as Node)))
        this.write(cell, [unseen]);
  }

  private write(cell: Cell<Thing>, value: Value): void {
    const { state } = this.machine;
    const condition = this.conditions.get(cell);
    if (condition) state.write(condition, [true, false]);
    state.write(cell, value);
  }

  /** The cell of a variable whose tests tell something about each other. */
  private testedCellOf(node: Node): Cell<Thing> | undefined {
    const variable = node.type === "Identifier" ? this.machine.index.variableOf(node) : undefined;
    const cell = variable && this.cellOf(variable);
    return cell?.isOpen ? undefined : cell;
  }

  /** The truth value that an earlier test of a variable showed. */
  truthOf(node: Node): boolean | undefined {
    const cell = this.testedCellOf(node);
    const [isTrue, ...others] = (cell && this.conditions.get(cell)?.holds) ?? [];
    return others.length ? undefined : isTrue;
  }

  /** Runs the rest of the path for one truth value of a variable. */
  assume(node: Node, isTrue: boolean): void {
    const cell = this.testedCellOf(node);
    if (!cell) return;
    const condition = entryOf(this.conditions, cell, () => new Condition());
    this.machine.state.assume(condition, isTrue);
  }

  /** Notes that an `eval` may have written every variable. */
  expose(): void {
    this.hasEval = true;
    for (const cell of this.assignable) this.write(cell, union([cell.holds, [unseen]]));
  }

  /** What a variable holds in the current activation, or in the outer one that has the variable. */
  cellOf(variable: Scope.Variable): Cell<Thing> {
    const { frames } = this.machine;
    const owner = frames.ownerOf(variable);
    const known = owner.memory.variables.get(variable);
    if (known) return known;
    const cell = this.makeCell(variable, owner.memory);
    frames.within(owner, () => this.initialize(variable, cell));
    const isUnknown = cell.isOpen || (this.hasEval && this.assignable.has(cell));
    if (isUnknown) cell.holds = union([cell.holds, [unseen]]);
    return cell;
  }

  private makeCell(variable: Scope.Variable, { variables }: Memory): Cell<Thing> {
    const { references, scope } = variable;
    const isPrivate = references.every(({ from }) => from.variableScope === scope.variableScope);
    const isOpen = this.machine.region.isOpen(variable);
    const cell = new Cell<Thing>([], undefined, { isOpen, isPrivate });
    variables.set(variable, cell);
    if (this.machine.index.changesTo(variable).length) this.changeable.set(cell, variable);
    if (!isConstant(variable)) this.assignable.add(cell);
    return cell;
  }

  /** Gives the current pass of a loop its own copy of a variable. */
  carry(variable: Scope.Variable, value: Value): void {
    const { memory } = this.machine.frames.current;
    this.write(memory.variables.get(variable) ?? this.makeCell(variable, memory), value);
  }

  /** Gives a variable what it holds before a statement of the region writes it. */
  private initialize(variable: Scope.Variable, cell: Cell<Thing>): void {
    const definition = definitionOf(variable);
    const { calls, classes, expressions, heap, region, state } = this.machine;
    const { name, node, type } = definition;
    if (type === "FunctionName" && node.type === "FunctionDeclaration") {
      cell.holds = [calls.makeFunction(node)];
      return;
    }
    const isMade = type === "ClassName" || type === "Variable";
    if (!isMade || isAmbient(node) || isAmbient(definition.parent)) {
      const object = new AbstractObject(heap.declared(name), "type");
      cell.holds = [heap.adopt(object, name)];
      return;
    }
    if (region.has(node)) {
      if (type === "Variable" && definition.parent.kind === "var") cell.holds = [undefined];
      return;
    }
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
        // The region runs some of what the initializer reads at another time than the program.
        if (!region.isConstant(node.init as Node)) cell.holds = union([cell.holds, [unseen]]);
      });
  }

  read(node: Identifier): Value {
    const { heap, members, realm } = this.machine;
    if (node.name === "arguments") return this.readArguments();
    const variable = this.machine.index.variableOf(node);
    if (!variable)
      return constants.has(node.name)
        ? [constants.get(node.name)]
        : members.read([realm.globalObject], node.name, node);
    const cell = this.cellOf(variable);
    const isTrue = this.truthOf(node);
    const kept = cell.holds.filter((thing) => isTrue === undefined || truthOf(thing) !== !isTrue);
    return kept.length ? kept : cell.holds.length ? cell.holds : [heap.typed(node)];
  }

  /** The object that has the arguments of the current call. An arrow function has none. */
  private readArguments(): Value {
    const { frames, heap } = this.machine;
    const owner = frames.called;
    const passed = owner?.passed;
    if (!passed) return [unseen];
    const { args, node } = passed;
    const items = args.open ? [...args.values, args.rest ?? [unseen]] : args.values;
    passed.list ??= frames.within(owner, () => heap.makeList(node, items, !args.open, "arguments"));
    return [passed.list];
  }

  /** Outside strict mode, a parameter and its element of `arguments` are one variable. */
  private assignArgument(object: Value, keys: Keys, value: Value): void {
    const { frames, sourceCode } = this.machine;
    const { list, node } = frames.called?.passed ?? {};
    if (!node || !list || !object.includes(list)) return;
    const isMapped = !sourceCode.scopeManager.acquire(node, true)?.isStrict;
    const parameter = isMapped && keys.length === 1 && node.params[Number(keys[0])];
    if (parameter && parameter.type === "Identifier") this.bind(parameter, value);
  }

  /** What has a name that is no variable: the global object, or an object of a `with` statement. */
  holdersOf(node: Identifier): Value {
    const { realm, sourceCode } = this.machine;
    const { holder } = bindingOf(node, sourceCode);
    if (holder === "object") return [unseen];
    return holder === "unknown" ? [realm.globalObject, unseen] : [realm.globalObject];
  }

  /** Writes every variable that a declaration declares. */
  declare(node: Node, value: Value): void {
    for (const variable of this.machine.sourceCode.scopeManager.getDeclaredVariables(node))
      this.write(this.cellOf(variable), value);
  }

  /** Finds the place that an assignment writes, before the value is known. Gives what writes it. */
  locate(target: Node): (value: Value) => void {
    const { expressions, frames, members, model, realm, state } = this.machine;
    const node = unwrap(target);
    if (node.type !== "MemberExpression") return (value) => this.bind(node, value);
    const isSuper = node.object.type === "Super";
    const object = isSuper ? frames.current.self : expressions.evaluate(node.object);
    const keys = members.keysOf(node);
    return (value) => {
      if (!object.every(realm.isPresent)) state.noteRisk();
      eachKey(
        this.machine,
        keys,
        (key) => members.assign(object, key, value, node),
        () => model.each(present(object), (thing) => model.setAny(thing, value)),
      );
      this.assignArgument(object, keys, value);
    };
  }

  /** Assigns to a binding pattern or to the target of an assignment. */
  bind(target: Node, value: Value): void {
    const { expressions, heap, members, model, protocols, realm, state } = this.machine;
    this.machine.spend(1);
    const node = unwrap(target);
    switch (node.type) {
      case "Identifier": {
        const variable = this.machine.index.variableOf(node);
        if (variable) this.write(this.cellOf(variable), value);
        else members.assign(this.holdersOf(node), node.name, value, node);
        break;
      }
      case "MemberExpression":
        this.locate(node)(value);
        break;
      case "AssignmentPattern": {
        const given = value.filter((item) => item !== undefined);
        // The default says that the value can be missing, whatever its type says.
        const isDefault =
          given.length < value.length || given.some((item) => truthOf(item) === undefined);
        const ways = [...(given.length ? [true] : []), ...(isDefault ? [false] : [])];
        this.bind(
          node.left,
          model.collect(ways, (isKept) => (isKept ? given : expressions.evaluate(node.right))),
        );
        break;
      }
      case "ArrayPattern": {
        const hasRest = node.elements.some((element) => element?.type === "RestElement");
        const list = protocols.toList(value, node, hasRest ? undefined : node.elements.length);
        if (!heap.visibleElements(list)) state.noteRisk();
        for (const [index, element] of node.elements.entries()) {
          if (element?.type === "RestElement") {
            const items = heap.visibleElements(list)?.slice(index);
            const rest = items ?? [heap.itemsIn(list, element.argument)];
            this.bind(element.argument, [heap.makeList(element, rest, !!items)]);
          } else if (element) this.bind(element, heap.elementAt(list, index, element));
        }
        break;
      }
      case "ObjectPattern": {
        if (!value.every(realm.isPresent)) state.noteRisk();
        const last = node.properties[node.properties.length - 1];
        const excluded: Keys[] | undefined = last?.type === "RestElement" ? [] : undefined;
        for (const property of node.properties) {
          if (property.type === "RestElement") {
            const rest = heap.make(property, {});
            model.copy(rest, value, "define", property, excluded);
            this.bind(property.argument, [rest]);
            continue;
          }
          const at =
            property.value.type === "AssignmentPattern" ? property.value.left : property.value;
          const keys = members.keysOf(property);
          excluded?.push(keys);
          const given =
            keys === "any"
              ? members.readAny(value, at)
              : union(keys.map((key) => members.read(value, key, property, at)));
          this.bind(property.value, given);
        }
        break;
      }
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

  /** Stores the parameters that a constructor declares as properties of its object. */
  storeProperties({ params }: FunctionNode): void {
    const { frames, members } = this.machine;
    for (const property of params as readonly Node[]) {
      if (!("parameter" in property)) continue;
      const { parameter } = property as { parameter: Identifier | AssignmentPattern };
      const name = parameter.type === "AssignmentPattern" ? parameter.left : parameter;
      if (name.type !== "Identifier") continue;
      members.assign(frames.current.self, name.name, this.read(name), name);
    }
  }

  private bindParameter(parameter: Node, index: number, args: Arguments): void {
    const { heap } = this.machine;
    const { open, rest, values } = args;
    if (parameter.type === "RestElement") {
      const { argument } = parameter;
      const given = [...values.slice(index), ...(rest ? [rest] : [])];
      const isTyped = open && !rest;
      this.bind(argument, [
        isTyped ? heap.typed(argument) : heap.makeList(parameter, given, !open),
      ]);
    } else if (index < values.length || !open) this.bind(parameter, values[index] ?? [undefined]);
    else {
      const isOptional = parameter.type === "AssignmentPattern";
      const named = isOptional ? parameter.left : parameter;
      const given = rest ? this.machine.identity.pick(rest, named) : [heap.typed(named)];
      this.bind(parameter, rest || isOptional ? union([given, [undefined]]) : given);
    }
  }
}

function isConstant({ defs }: Scope.Variable): boolean {
  return defs.every(({ type, parent }) => type === "Variable" && parent.kind === "const");
}
