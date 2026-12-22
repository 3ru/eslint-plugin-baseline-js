import type { Scope, SourceCode } from "eslint";
import type {
  ArrowFunctionExpression,
  CallExpression,
  Class,
  Expression,
  ForInStatement,
  ForOfStatement,
  FunctionDeclaration,
  FunctionExpression,
  Identifier,
  MemberExpression,
  NewExpression,
  Node,
  ObjectExpression,
  PropertyDefinition,
  SpreadElement,
  Super,
  SwitchStatement,
  TryStatement,
} from "estree";
import type ts from "typescript";
import { isTypeSyntax, unwrap } from "../../../util/ast";
import { languageObjects, type PlatformTypes } from "../platform-types";
import { anyArguments, builtins, keysIn, type Machine } from "./builtins";
import {
  AbstractObject,
  type Arguments,
  argumentsOf,
  createObjectModel,
  type Origin,
  type PlatformMember,
  type Slot,
  type Thing,
  type Value,
} from "./objects";
import { createRealm } from "./realm";
import { Cell, type Path, State, union, unseen } from "./state";
import {
  type Callbacks,
  createDocumentState,
  isVisibleFunction,
  reactionsTo,
} from "./web-builtins";

/** Every member that running the file reads at one place. */
export interface Reads {
  /** Some read has no visible write behind it, so the declared type answers for it. */
  described: boolean;
  /** Some read finds a value that the program supplied, or a copy without the member. */
  program: boolean;
  readonly members: Set<PlatformMember>;
  /** The types of objects whose own member stayed in place when a copy or a write named it. */
  readonly kept: Set<ts.Type>;
  /** The types of the copied sources that supplied a value. */
  readonly suppliedBy: Set<ts.Type>;
}

type FunctionNode = FunctionDeclaration | FunctionExpression | ArrowFunctionExpression;
type Closure = { readonly node: FunctionNode; readonly home: AbstractObject | undefined };

/** A place that a `break`, `continue`, `throw` or `return` goes to. */
interface JumpTarget {
  readonly kind: "loop" | "iteration" | "switch" | "block" | "try" | "function";
  readonly label?: string;
  readonly leave: () => false;
}

interface Context {
  readonly self: Value;
  /** The object whose prototype `super` reads. */
  readonly home?: AbstractObject;
  /** Runs `super()`. */
  readonly initializeParent?: (args: Arguments) => void;
}

/** What one call site keeps between its calls of a function, so that repeated runs can converge. */
interface Memory {
  readonly variables: Map<Scope.Variable, Cell<Thing>>;
  readonly objects: Map<Node, Map<unknown, AbstractObject>>;
  readonly calls: Map<Node, Map<Node, Memory>>;
}

/** One activation of the module body, a function, or a class initializer. */
interface Frame extends Context {
  readonly scope: Scope.Scope | null;
  readonly parent?: Frame;
  readonly memory: Memory;
  readonly targets: JumpTarget[];
  readonly returned: Thing[];
  /** What the current statement awaits. */
  awaited?: Value;
  /** Whether a queued job runs the rest of the body. */
  isSuspended: boolean;
}

interface ClassRecord {
  readonly node: Class;
  readonly parent: Value | undefined;
  readonly prototype: AbstractObject;
  readonly initializer: FunctionNode | undefined;
  readonly fields: readonly PropertyDefinition[];
  readonly frame: Frame;
}

interface Settlement {
  isSettled: boolean;
  result: Value;
  readonly waiting: (() => void)[];
}

class OutOfSteps extends Error {}

const stepsPerToken = 40;
const maxCallDepth = 8;
const maxRuns = 12;
const maxNesting = 200;
const maxElements = 32;

export interface Evaluation {
  /** What a member, a pattern property or a global name read, if the place ran on an object. */
  readsAt(node: Node): Reads | undefined;
  /** How many arguments or elements a spread gives, if every run agrees. */
  spreadLength(node: SpreadElement): number | undefined;
}

/**
 * Runs the file over sets of values: the module body, then queued jobs, then every function that code
 * outside the file can call, until another round adds nothing. The work is limited to a fixed number
 * of steps for each token. Past the limit no read has a result. Code that never runs has none either.
 */
export function evaluate(
  { ast, scopeManager, visitorKeys }: SourceCode,
  types: PlatformTypes,
  /** The names of members that a copy has to account for. */
  tracked: ReadonlySet<string>,
): Evaluation {
  let steps = 1000 + ast.tokens.length * stepsPerToken;
  function spend(count: number): void {
    steps -= count;
    if (steps < 0) throw new OutOfSteps();
  }

  const state = new State(spend);
  const reads = new Map<Node, Reads>();
  const spreadLengths = new Map<SpreadElement, number | undefined>();
  const objects: AbstractObject[] = [];
  const closures = new Map<AbstractObject, Closure>();
  const classes = new Map<AbstractObject, ClassRecord>();
  const settlements = new Map<AbstractObject, Settlement>();
  const constructed = new Map<Thing, Arguments>();
  const jobs: (() => void)[] = [];
  /** Callbacks of Web APIs. Each runs after every queued job. */
  const tasks: (() => void)[] = [];
  /** How many times each function ran. */
  const called = new Map<Node, number>();
  const running = new Set<Node>();
  const exposed = new Set<AbstractObject>();
  const exported = new Set<Scope.Variable>();
  /** Set by an `eval`, after which no write is known. */
  let isForgotten = false;
  let isCallingBack = false;
  /** Counts the operations that may throw. */
  let risks = 0;
  /** How many calls, and how many expressions and statements, are under way. */
  let callDepth = 0;
  let nesting = 0;

  const variables = new Map<Identifier, Scope.Variable>();
  const declared = new Set<string>();
  for (const scope of scopeManager.scopes) {
    for (const variable of scope.variables)
      for (const name of variable.identifiers) {
        variables.set(name, variable);
        declared.add(variable.name);
      }
    for (const { identifier, resolved } of scope.references)
      if (resolved) variables.set(identifier as Identifier, resolved);
  }

  const realm = createRealm(types, tracked, adopt, (type) => {
    const records = [...classes.values()].reverse();
    return records.find(({ node }) => types.isInstance(type, node))?.prototype;
  });
  const model = createObjectModel(state, realm, call);
  const { each } = model;
  let frame = activate(createMemory(), scopeManager.globalScope, undefined, { self: [undefined] });

  function createMemory(): Memory {
    return { variables: new Map(), objects: new Map(), calls: new Map() };
  }

  function memoryOf(site: Node, code: Node): Memory {
    return entryOf(
      entryOf(frame.memory.calls, site, () => new Map()),
      code,
      createMemory,
    );
  }

  function activate(
    memory: Memory,
    scope: Scope.Scope | null,
    parent: Frame | undefined,
    { self, home, initializeParent }: Context,
  ): Frame {
    const context = { self, home, initializeParent };
    return { memory, scope, parent, ...context, targets: [], returned: [], isSuspended: false };
  }

  function within<T>(next: Frame, action: () => T): T {
    const previous = frame;
    frame = next;
    const result = action();
    frame = previous;
    return result;
  }

  function collect<T>(alternatives: readonly T[], produce: (alternative: T) => Value): Value {
    const values: Value[] = [];
    each(alternatives, (alternative) => {
      values.push(produce(alternative));
    });
    return union(values);
  }

  // Objects

  function adopt(object: AbstractObject): AbstractObject {
    object.exists.holds = [true];
    if (isForgotten) object.others.holds = [unseen];
    objects.push(object);
    return object;
  }

  /** The object that a place makes. Running the place again in one activation makes it anew. */
  function make(site: Node, origin: Origin, role: unknown = "value"): AbstractObject {
    const made = entryOf(frame.memory.objects, site, () => new Map<unknown, AbstractObject>());
    const object = entryOf(made, role, () => {
      const created = new AbstractObject(
        origin,
        role === "prototype" ? (key) => realm.classKeys.add(key) : undefined,
      );
      objects.push(created);
      return created;
    });
    object.origin = origin;
    state.write(object.exists, [true]);
    model.fill(object, isForgotten ? unseen : "absent");
    return object;
  }

  function typed(node: Node): AbstractObject {
    return make(node, { type: () => types.typeAt(node) }, "typed");
  }

  function makeArray(site: Node, elements: readonly Value[], role?: unknown): AbstractObject {
    const array = make(site, { type: () => types.typeAt(site) }, role);
    setElements(array, elements);
    return array;
  }

  /** Long arrays keep no elements, so that growing one in a loop stays linear. */
  function setElements(array: AbstractObject, elements: readonly Value[] | undefined): void {
    if (!elements || elements.length > maxElements) {
      state.write(array.elements, [unseen]);
      return;
    }
    // An equal list is the same list, so that a repeated write leaves the state as it was.
    const known = array.elements.holds.find(
      (list) =>
        list !== unseen &&
        list.length === elements.length &&
        list.every((value, index) => isSameValue(value, elements[index])),
    );
    state.write(array.elements, [known ?? elements]);
  }

  function visibleElements(value: Value): readonly Value[] | undefined {
    const [thing] = value;
    if (value.length !== 1 || !(thing instanceof AbstractObject)) return;
    const { holds } = thing.elements;
    return holds.length === 1 && holds[0] !== unseen ? holds[0] : undefined;
  }

  function setPrototype(object: Thing, prototype: Value): void {
    if (!(object instanceof AbstractObject)) return;
    object.prototype ??= new Cell(realm.prototypesOf(object), object.exists);
    state.write(object.prototype, prototype);
  }

  function makeFunction(node: FunctionNode, home?: AbstractObject): AbstractObject {
    const closure = frame;
    const isArrow = node.type === "ArrowFunctionExpression";
    const object = make(node, {
      type: () => types.typeAt(node),
      invoke: (self, args, at) =>
        invoke(node, closure, isArrow ? closure : { self, home }, args, at),
    });
    closures.set(object, { node, home });
    if (!isArrow) {
      const prototype = make(node, {}, "prototype");
      model.define(prototype, "constructor", { value: [object], writable: true });
      model.define(object, "prototype", { value: [prototype], writable: true });
    }
    return object;
  }

  // Members

  function readsAt(node: Node): Reads {
    return entryOf(reads, node, () => ({
      ...{ described: false, program: false },
      ...{ members: new Set<PlatformMember>(), kept: new Set<ts.Type>() },
      suppliedBy: new Set<ts.Type>(),
    }));
  }

  /** Reads a member and records at `site` where each value comes from. */
  function read(target: Value, key: string, site: Node, at = site, receiver?: Value): Value {
    const record = readsAt(site);
    return collect(target, (thing) => {
      if (thing === unseen) {
        record.described = true;
        return [typed(at)];
      }
      return model.get(
        thing,
        key,
        at,
        (found, value) => {
          if (found === "skipped") record.program = true;
          else if (found === "absent") record.described = true;
          else if ("property" in found) {
            for (const item of value)
              if (isAtHome(item, found.holder, key)) record.described = true;
              else recordValue(record, key, item);
          } else {
            const type = found.isKept && found.describedBy.origin.type?.();
            if (type) record.kept.add(type);
            else record.described = true;
          }
        },
        receiver,
      );
    });
  }

  function recordValue(record: Reads, key: string, value: Thing): void {
    const { member, suppliedBy } = value instanceof AbstractObject ? value.origin : ({} as Origin);
    if (member?.prop === key) record.members.add(member);
    else record.program = true;
    if (suppliedBy) record.suppliedBy.add(suppliedBy);
  }

  function assign(target: Value, key: string, value: Value, site: Node): void {
    each(target, (thing) => {
      const runsPlatform = model.set(thing, key, value, site);
      readsAt(site)[runsPlatform ? "described" : "program"] = true;
    });
  }

  /** The keys that a member, a property or a class member names. None if they are not visible. */
  function keysOf(node: { computed?: boolean; key?: Node; property?: Node }): readonly string[] {
    const key = node.key ?? node.property;
    if (!key) return [];
    if (key.type === "PrivateIdentifier") return [`#${key.name}`];
    if (!node.computed && key.type === "Identifier") return [key.name];
    return keysIn(evaluateNode(key));
  }

  function evaluateMember(node: MemberExpression) {
    const isSuper = node.object.type === "Super";
    const self = isSuper ? frame.self : evaluateNode(node.object);
    const parents: Value = frame.home ? realm.prototypesOf(frame.home) : [unseen];
    const keys = keysOf(node);
    const values = keys.map((key) => read(isSuper ? parents : self, key, node, node, self));
    return { self, value: keys.length ? union(values) : [typed(node)] };
  }

  // Variables

  function cellOf(variable: Scope.Variable): Cell<Thing> {
    const { variableScope } = variable.scope;
    let owner = frame;
    while (owner.scope !== variableScope && owner.parent) owner = owner.parent;
    const scope = owner;
    return entryOf(
      owner.memory.variables,
      variable,
      () => new Cell(within(scope, () => initialValue(variable))),
    );
  }

  /** What a binding holds before a statement writes it: nothing, if only a statement can. */
  function initialValue({ defs: [definition] }: Scope.Variable): Value {
    const { name, node, type } = definition;
    if (type === "FunctionName" && node.type === "FunctionDeclaration") return [makeFunction(node)];
    const isWritten = type === "ClassName" || type === "Variable";
    if (isWritten && !isAmbient(node) && !isAmbient(definition.parent)) return [];
    return [adopt(new AbstractObject({ type: () => types.typeAt(name) }))];
  }

  function readVariable(node: Identifier): Value {
    if (node.name === "undefined") return [undefined];
    const variable = variables.get(node);
    if (!variable?.defs.length)
      return variable && variable.scope.type !== "global"
        ? [unseen]
        : read([realm.globalObject], node.name, node);
    const { holds } = cellOf(variable);
    return holds.length ? holds : [typed(node)];
  }

  /** Assigns to a binding pattern or to the target of an assignment. */
  function bind(target: Node, value: Value): void {
    spend(1);
    const node = unwrap(target);
    switch (node.type) {
      case "Identifier": {
        const variable = variables.get(node);
        if (variable?.defs.length) state.write(cellOf(variable), value);
        else assign([realm.globalObject], node.name, value, node);
        break;
      }
      case "MemberExpression": {
        const object = node.object.type === "Super" ? frame.self : evaluateNode(node.object);
        for (const key of keysOf(node)) assign(object, key, value, node);
        break;
      }
      case "AssignmentPattern": {
        const given = value.filter((item) => item !== undefined);
        const isMissing = given.length < value.length;
        bind(node.left, isMissing ? union([given, evaluateNode(node.right)]) : value);
        break;
      }
      case "ArrayPattern":
        for (const [index, element] of node.elements.entries()) {
          if (element?.type === "RestElement") bind(element.argument, [typed(element.argument)]);
          else if (element) bind(element, elementAt(value, index, element));
        }
        break;
      case "ObjectPattern":
        for (const property of node.properties) {
          if (property.type === "RestElement") {
            const rest = make(property, {});
            model.copy(rest, value, "define", property);
            bind(property.argument, [rest]);
            continue;
          }
          const at =
            property.value.type === "AssignmentPattern" ? property.value.left : property.value;
          const keys = keysOf(property);
          const values = keys.map((key) => read(value, key, property, at));
          bind(property.value, keys.length ? union(values) : [typed(at)]);
        }
        break;
      default:
        if ("parameter" in node) bind(node.parameter as Node, value);
        else evaluateNode(node);
    }
  }

  function elementAt(array: Value, index: number, at: Node): Value {
    const elements = visibleElements(array);
    return elements ? (elements[index] ?? [undefined]) : [typed(at)];
  }

  // Calls

  function call(callee: Thing, self: Value, args: Arguments, at: Node): Value {
    spend(1);
    risks++;
    if (callDepth >= maxCallDepth) return [typed(at)];
    callDepth++;
    const result = enter(callee, self, args, at);
    callDepth--;
    return result;
  }

  function enter(callee: Thing, self: Value, args: Arguments, at: Node): Value {
    if (!(callee instanceof AbstractObject)) return callUnseen(args, at);
    const { invoke: run, builtin = "", member, type, isLanguage = false } = callee.origin;
    if (run) return run(self, args, at);
    const operation = builtins.get(builtin);
    if (operation) return operation(machine, { self, args, at });
    const given = { ...args, values: [self, ...args.values] };
    const isGiven = args.values.flat().some((thing) => thing instanceof AbstractObject);
    if (isGiven && !member && !types.isPlatformFunction(type?.())) return callUnseen(args, at);
    return callPlatform(given, at, isLanguage);
  }

  function callUnseen(args: Arguments, at: Node): Value {
    const result = callPlatform(args, at, true);
    disclose(args.values.flat());
    return result;
  }

  /** Code that is not visible may have written any member of the platform objects that it gets. */
  function disclose(value: Value, seen = new Set<Thing>()): void {
    for (const thing of value) {
      if (!(thing instanceof AbstractObject) || seen.has(thing)) continue;
      seen.add(thing);
      if (thing.origin.type || thing.prototype) model.hide(thing);
      else
        for (const { holds } of thing.properties.values())
          for (const slot of holds)
            if (typeof slot === "object" && "value" in slot) disclose([slot.value], seen);
    }
  }

  /**
   * Platform code leaves the members of its arguments alone. ECMAScript functions may run a function
   * that they get. Web APIs run it from a later task.
   */
  function callPlatform({ values }: Arguments, at: Node, isLanguage: boolean): Value {
    const given = values.flat();
    expose(given);
    const callbacks: Callbacks[] = [{ self: unseen, callbacks: given.filter(isVisibleFunction) }];
    if (isLanguage) mayCall(callbacks, at);
    else {
      mayCall(reactionsTo(machine, given, at), at);
      if (callbacks[0].callbacks.length) tasks.push(() => mayCall(callbacks, at));
    }
    return [typed(at)];
  }

  /** A callback that itself gives away callbacks leaves them to the entries. */
  function mayCall(entries: readonly Callbacks[], at: Node): void {
    if (isCallingBack) return;
    isCallingBack = true;
    const paths = entries.flatMap(({ self, callbacks }) =>
      callbacks.map((callback) => () => {
        call(callback, [self], anyArguments, at);
        return true;
      }),
    );
    if (paths.length) state.branch([() => true, ...paths]);
    isCallingBack = false;
  }

  function expose(value: Value): void {
    for (const thing of value) {
      if (!(thing instanceof AbstractObject)) continue;
      if (closures.has(thing) || classes.has(thing)) exposed.add(thing);
      if (thing.elements.holds[0] !== unseen) state.write(thing.elements, [unseen]);
    }
  }

  function invoke(
    node: FunctionNode,
    closure: Frame,
    context: Context,
    args: Arguments,
    at: Node,
  ): Value {
    const runs = called.get(node) ?? 0;
    // An entry passes its own node. It always runs, so that every read in the file has a result.
    const isRepeated = !state.certain && at !== node && runs >= maxRuns;
    if (node.generator || !node.body || running.has(node) || isRepeated)
      return callUnseen(args, at);
    called.set(node, runs + 1);
    running.add(node);
    const activation = activate(
      memoryOf(at, node),
      scopeManager.acquire(node, true),
      closure,
      context,
    );
    const pending = node.async ? makePromise(at) : undefined;
    within(activation, () => {
      complete(() => {
        node.params.filter(isNotThis).forEach((parameter, index) => {
          bindParameter(parameter, index, args);
        });
        if (node.body.type === "BlockStatement") return runBody(node.body.body, 0, pending?.settle);
        frame.returned.push(...evaluateNode(node.body));
        return false;
      }, pending?.settle);
    });
    running.delete(node);
    return pending ? [pending.promise] : union([[], activation.returned]);
  }

  /** TypeScript declares the type of `this` as a first parameter. */
  function isNotThis(parameter: Node): boolean {
    return parameter.type !== "Identifier" || parameter.name !== "this";
  }

  function bindParameter(parameter: Node, index: number, { values, open }: Arguments): void {
    if (parameter.type === "RestElement") {
      const { argument } = parameter;
      bind(argument, [open ? typed(argument) : makeArray(parameter, values.slice(index))]);
    } else if (index < values.length || !open) bind(parameter, values[index] ?? [undefined]);
    else
      bind(parameter, [typed(parameter.type === "AssignmentPattern" ? parameter.left : parameter)]);
  }

  /** Runs a body to its end, or to the first `await`. */
  function complete(body: Path, settle: ((value: Value) => void) | undefined): void {
    const activation = frame;
    activation.isSuspended = false;
    state.region((leave) => {
      activation.targets.push({ kind: "function", leave });
      if (body()) activation.returned.push(undefined);
      activation.targets.length = 0;
      return true;
    });
    if (!activation.isSuspended) settle?.(union([[], activation.returned]));
  }

  /** Runs statements in order. An `await` queues the statements after it. */
  function runBody(
    body: readonly Node[],
    start: number,
    settle: ((value: Value) => void) | undefined,
  ): boolean {
    for (let index = start; index < body.length; index++) {
      if (!run(body[index])) return false;
      const { awaited } = frame;
      if (!awaited) continue;
      const activation = frame;
      activation.awaited = undefined;
      activation.isSuspended = true;
      afterwards(awaited, () => {
        within(activation, () => complete(() => runBody(body, index + 1, settle), settle));
      });
      return false;
    }
    return true;
  }

  function makePromise(site: Node) {
    const promise = make(site, { type: () => types.typeAt(site) }, "promise");
    const settlement: Settlement = { isSettled: false, result: [], waiting: [] };
    settlements.set(promise, settlement);
    return { promise, settle: (value: Value) => settle(settlement, value) };
  }

  /** What a value settles to, once the promises in it have settled. */
  function settledValue(value: Value): Value {
    return union(
      value.map((thing) => {
        const settlement = thing instanceof AbstractObject ? settlements.get(thing) : undefined;
        if (settlement) return settlement.result;
        return thing instanceof AbstractObject && thing.origin.type ? [unseen] : [thing];
      }),
    );
  }

  function afterwards(value: Value, job: (settled: Value) => void): void {
    const isCertain = state.certain;
    const queued = () =>
      each(isCertain ? [true] : [true, false], (isQueued) => {
        if (isQueued) job(settledValue(value));
      });
    for (const thing of value) {
      const settlement = thing instanceof AbstractObject ? settlements.get(thing) : undefined;
      if (settlement && !settlement.isSettled) {
        settlement.waiting.push(queued);
        return;
      }
    }
    jobs.push(queued);
  }

  function runJobs(): void {
    for (;;) {
      const job = jobs.shift() ?? tasks.shift();
      if (job) job();
      else if (!settlePending()) return;
    }
  }

  function settle(settlement: Settlement, value: Value): void {
    settlement.isSettled = true;
    settlement.result = union([settlement.result, value]);
    jobs.push(...settlement.waiting.splice(0));
  }

  /** A promise that no visible code settles still settles some time. */
  function settlePending(): boolean {
    for (const settlement of settlements.values()) {
      if (settlement.isSettled || !settlement.waiting.length) continue;
      settle(settlement, [unseen]);
      return true;
    }
    return false;
  }

  function evaluateArguments(nodes: readonly (Expression | SpreadElement | null)[]): Arguments {
    const values: Value[] = [];
    for (const node of nodes) {
      if (node?.type !== "SpreadElement") {
        values.push(node ? evaluateNode(node) : [undefined]);
        continue;
      }
      const given = evaluateNode(node.argument);
      const elements = visibleElements(given) ?? tupleElements(given);
      const known = spreadLengths.has(node) ? spreadLengths.get(node) : elements?.length;
      spreadLengths.set(node, known === elements?.length ? known : undefined);
      if (!elements) return { values, open: true };
      values.push(...elements);
    }
    return { values, open: false };
  }

  function tupleElements(value: Value): readonly Value[] | undefined {
    const [thing] = value;
    const type = thing instanceof AbstractObject ? thing.origin.type?.() : undefined;
    const length = value.length === 1 ? types.tupleLength(type) : undefined;
    return length === undefined ? undefined : Array.from({ length }, () => [unseen]);
  }

  function evaluateCall(node: CallExpression): Value {
    const callee = unwrap(node.callee);
    if (callee.type === "Super") {
      const args = evaluateArguments(node.arguments);
      let owner: Frame | undefined = frame;
      while (owner && !owner.initializeParent) owner = owner.parent;
      owner?.initializeParent?.(args);
      return [undefined];
    }
    const { self, value } =
      callee.type === "MemberExpression"
        ? evaluateMember(callee)
        : { self: [undefined], value: evaluateNode(callee) };
    const args = evaluateArguments(node.arguments);
    if (
      callee.type === "Identifier" &&
      callee.name === "eval" &&
      !variables.get(callee)?.defs.length
    )
      forget(args.values[0] ?? []);
    const isOptional = value.includes(undefined) && value.length > 1;
    const callees = isOptional ? value : value.filter((thing) => thing !== undefined);
    return collect(callees, (thing) =>
      thing === undefined ? [undefined] : call(thing, self, args, node),
    );
  }

  /** `eval` can write anything, unless its code is visible and names nothing in the file. */
  function forget(code: Value): void {
    const names: readonly string[] = code.join().match(/[\w$]+/g) ?? [];
    const isVisible = code.every((item) => typeof item === "string");
    if (isVisible && !names.some((name) => tracked.has(name) || declared.has(name))) return;
    isForgotten = true;
    for (const object of objects) model.fill(object, unseen);
    for (let owner: Frame | undefined = frame; owner; owner = owner.parent)
      for (const [{ defs }, cell] of owner.memory.variables)
        if (defs[0].type !== "Variable" || defs[0].parent.kind !== "const")
          state.write(cell, [unseen]);
  }

  // Classes

  function evaluateClass(node: Class): Value {
    const parent = node.superClass ? evaluateNode(node.superClass) : undefined;
    const constructor = make(node, { type: () => types.typeAt(node) });
    const prototype = make(node, {}, "prototype");
    if (parent) {
      setPrototype(constructor, parent);
      setPrototype(
        prototype,
        collect(parent, (thing) => model.get(thing, "prototype", node)),
      );
    }
    model.define(prototype, "constructor", { value: [constructor], writable: true });
    model.define(constructor, "prototype", { value: [prototype] });
    for (const variable of scopeManager.getDeclaredVariables(node))
      state.write(cellOf(variable), [constructor]);
    let initializer: FunctionNode | undefined;
    const fields: PropertyDefinition[] = [];
    const statics: Path[] = [];
    for (const member of node.body.body) {
      if (member.type === "StaticBlock") {
        statics.push(() => member.body.every(run));
      } else if (member.type === "MethodDefinition") {
        const home = member.static ? constructor : prototype;
        if (member.kind === "constructor") initializer = member.value;
        else defineMethod(home, member, makeFunction(member.value, home), false);
      } else if (member.type === "PropertyDefinition" && !isAmbient(member)) {
        if (!member.static) fields.push(member);
        else statics.push(() => defineField([constructor], member));
      }
    }
    classes.set(constructor, { node, parent, prototype, initializer, fields, frame });
    const memory = memoryOf(node, node);
    within(activate(memory, null, frame, { self: [constructor], home: constructor }), () => {
      for (const member of node.body.body) decorate(member, constructor);
      for (const initialize of statics) initialize();
    });
    const decorated = decorate(node, constructor);
    if (decorated[0] !== constructor)
      for (const variable of scopeManager.getDeclaredVariables(node))
        state.write(cellOf(variable), decorated);
    return decorated;
  }

  /** Runs the decorators of a class or a member. Returns the class, or what replaces it. */
  function decorate(node: Node, constructor: AbstractObject): Value {
    const { decorators = [] } = node as { decorators?: { expression: Expression }[] };
    let current: Value = [constructor];
    for (const { expression } of [...decorators].reverse()) {
      const addInitializer = make(expression, {
        type: () => undefined,
        invoke: (_self, { values: [callbacks = []] }, at) =>
          collect(callbacks, (callback) => call(callback, [constructor], argumentsOf(), at)),
      });
      const context = make(expression, {}, "context");
      model.define(context, "addInitializer", { value: [addInitializer] });
      const isClass = node.type === "ClassDeclaration" || node.type === "ClassExpression";
      const args = argumentsOf(isClass ? current : [typed(node)], [context]);
      const results = collect(evaluateNode(expression), (callee) =>
        call(callee, [undefined], args, expression),
      );
      const replaced = results.filter((thing) => thing !== undefined);
      if (isClass && replaced.length) current = replaced;
    }
    return current;
  }

  function defineMethod(
    target: AbstractObject,
    node: { kind: string; computed: boolean; key: Node },
    method: AbstractObject,
    enumerable: boolean,
  ): void {
    const field = node.kind === "get" || node.kind === "set" ? node.kind : "value";
    const attributes = {
      enumerable,
      configurable: true,
      ...(field === "value" && { writable: true }),
    };
    for (const key of keysOf(node)) model.define(target, key, { [field]: [method], ...attributes });
  }

  function defineField(target: Value, node: PropertyDefinition): boolean {
    const value = node.value ? evaluateNode(node.value) : [undefined];
    for (const key of keysOf(node))
      each(target, (thing) => {
        if (thing instanceof AbstractObject)
          model.write(thing, key, value, { enumerable: true, writable: true, configurable: true });
      });
    return true;
  }

  function construct(callee: Thing, args: Arguments, at: Node): Value {
    spend(1);
    const isVisible =
      callee instanceof AbstractObject && (classes.has(callee) || closures.has(callee));
    if (!isVisible) {
      const { origin, others } = callee instanceof AbstractObject ? callee : new AbstractObject({});
      const { builtin = "" } = origin;
      const isLanguage = languageObjects.has(builtin);
      if (isLanguage && builtin.endsWith("Array")) return [makeTypedArray(at, args)];
      if (builtin === "Promise" || builtin === "Proxy") return call(callee, [undefined], args, at);
      callPlatform(args, at, isLanguage);
      const instance = typed(at);
      constructed.set(instance, args);
      // An object made through a proxy can have any member.
      if (!others.holds.includes("absent")) disclose([instance]);
      return [instance];
    }
    const instance = make(at, {}, callee);
    setPrototype(instance, model.get(callee, "prototype", at));
    initialize(callee, instance, args, at);
    return [instance];
  }

  /** An array from its elements, or from its length. */
  function makeTypedArray(at: Node, { values, open }: Arguments): AbstractObject {
    const [first = [0]] = values;
    const elements = visibleElements(first);
    if (elements) return makeArray(at, elements);
    const [length] = first;
    const isLength = !open && values.length < 2 && first.length === 1 && typeof length === "number";
    if (!isLength || !(length <= maxElements)) return typed(at);
    return makeArray(
      at,
      Array.from({ length }, () => [unseen]),
    );
  }

  /** Runs the constructors of a class chain on an instance, base class first. */
  function initialize(callee: Thing, instance: AbstractObject, args: Arguments, at: Node): void {
    if (!(callee instanceof AbstractObject)) return;
    const record = classes.get(callee);
    if (!record) {
      if (closures.has(callee)) call(callee, [instance], args, at);
      return;
    }
    called.set(record.node, 1);
    const { parent, initializer, fields } = record;
    const memory = memoryOf(at, record.node);
    const initializeFields = () =>
      within(activate(memory, null, record.frame, { self: [instance] }), () => {
        for (const field of fields) defineField([instance], field);
      });
    const initializeParent = (given: Arguments) => {
      each(parent ?? [], (thing) => initialize(thing, instance, given, at));
      initializeFields();
    };
    if (!initializer) return initializeParent(args);
    if (!parent) initializeFields();
    const context = { self: [instance], home: record.prototype, initializeParent };
    invoke(initializer, record.frame, context, args, at);
  }

  // Expressions

  function evaluateNode(node: Node): Value {
    spend(1);
    if (nesting >= maxNesting) return [typed(node)];
    nesting++;
    const value = evaluateKind(node);
    nesting--;
    return value;
  }

  function evaluateKind(node: Node): Value {
    switch (node.type) {
      case "Identifier":
        return readVariable(node);
      case "Literal":
        return "regex" in node ? [typed(node)] : [node.value as Thing];
      case "TemplateLiteral":
        for (const expression of node.expressions) evaluateNode(expression);
        return node.expressions.length ? [unseen] : [node.quasis[0].value.cooked ?? ""];
      case "ThisExpression":
        return frame.self;
      case "ArrayExpression": {
        const { values, open } = evaluateArguments(node.elements);
        return [open ? typed(node) : makeArray(node, values)];
      }
      case "ObjectExpression":
        return [evaluateObject(node)];
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return [makeFunction(node)];
      case "ClassExpression":
        return evaluateClass(node);
      case "MemberExpression":
        return evaluateMember(node).value;
      case "CallExpression":
        return evaluateCall(node);
      case "NewExpression":
        return evaluateNew(node);
      case "AssignmentExpression": {
        if (node.operator === "=") {
          const value = evaluateNode(node.right);
          bind(node.left, value);
          return value;
        }
        const current = evaluateNode(node.left);
        if (node.operator === "??=" || node.operator === "||=" || node.operator === "&&=")
          return choose(node.operator, current, () => {
            const value = evaluateNode(node.right);
            bind(node.left, value);
            return value;
          });
        evaluateNode(node.right);
        bind(node.left, [unseen]);
        return [unseen];
      }
      case "LogicalExpression":
        return choose(node.operator, evaluateNode(node.left), () => evaluateNode(node.right));
      case "ConditionalExpression": {
        const isTrue = unanimous(evaluateNode(node.test), truthOf);
        const paths = [node.consequent, node.alternate];
        return isTrue === undefined
          ? collect(paths, evaluateNode)
          : evaluateNode(paths[isTrue ? 0 : 1]);
      }
      case "UnaryExpression": {
        if (node.operator === "delete") {
          const member = unwrap(node.argument);
          if (member.type !== "MemberExpression" || member.object.type === "Super") return [unseen];
          const object = evaluateNode(member.object);
          for (const key of keysOf(member)) each(object, (thing) => model.remove(thing, key));
          return [unseen];
        }
        const value = unanimous(evaluateNode(node.argument), truthOf);
        if (node.operator === "void") return [undefined];
        return node.operator === "!" && value !== undefined ? [!value] : [unseen];
      }
      case "BinaryExpression": {
        const [left, right] = [evaluateNode(node.left as Expression), evaluateNode(node.right)];
        return [compute(node.operator, left, right)];
      }
      case "UpdateExpression":
        evaluateNode(node.argument);
        bind(node.argument, [unseen]);
        return [unseen];
      case "SequenceExpression":
        return node.expressions.map(evaluateNode).pop() ?? [];
      case "AwaitExpression": {
        const value = evaluateNode(node.argument);
        frame.awaited = union([frame.awaited ?? [], value]);
        const settled = settledValue(value);
        return settled.length && !settled.includes(unseen) ? settled : [typed(node)];
      }
      default: {
        const inner = unwrap(node);
        if (inner !== node) return assertType(evaluateNode(inner), node);
        evaluateChildren(node);
        return [typed(node)];
      }
    }
  }

  function assertType(value: Value, node: Node): Value {
    for (const thing of value)
      if (thing instanceof AbstractObject) thing.assertedType ??= () => types.typeAt(node);
    return value;
  }

  function evaluateChildren(node: Node): void {
    for (const key of visitorKeys[node.type] ?? []) {
      const child = (node as unknown as Record<string, unknown>)[key];
      for (const item of Array.isArray(child) ? child : [child])
        if (isNode(item) && !isTypeSyntax(item)) run(item);
    }
  }

  function evaluateNew(node: NewExpression): Value {
    const callees = evaluateNode(node.callee);
    const args = evaluateArguments(node.arguments);
    return collect(callees, (callee) => construct(callee, args, node));
  }

  function evaluateObject(node: ObjectExpression): AbstractObject {
    const object = make(node, {});
    for (const property of node.properties) {
      if (property.type === "SpreadElement") {
        model.copy(object, evaluateNode(property.argument), "define", property);
      } else if (property.kind !== "init" || property.method) {
        const method = makeFunction(property.value as FunctionExpression, object);
        defineMethod(object, property, method, true);
      } else {
        const keys = keysOf(property);
        const value = evaluateNode(property.value as Expression);
        const isPrototype = !property.computed && !property.shorthand && keys[0] === "__proto__";
        if (isPrototype) setPrototype(object, value);
        else
          each(keys, (key) => {
            model.define(object, key, {
              value,
              enumerable: true,
              writable: true,
              configurable: true,
            });
          });
      }
    }
    return object;
  }

  /** The left operand of a logical operator, the right one, or both if the left one does not tell. */
  function choose(operator: string, left: Value, right: () => Value): Value {
    const isKept = unanimous(left, (thing) => {
      const isTrue = truthOf(thing);
      if (operator.startsWith("??"))
        return thing === null || thing === undefined
          ? false
          : isTrue === undefined
            ? undefined
            : true;
      return operator.startsWith("&&") && isTrue !== undefined ? !isTrue : isTrue;
    });
    if (isKept !== undefined) return isKept ? left : right();
    return collect([true, false], (isLeft) => (isLeft ? left : right()));
  }

  // Statements

  /** Runs a statement and returns whether control reaches the next one. */
  function run(node: Node): boolean {
    spend(1);
    if (nesting >= maxNesting) return true;
    nesting++;
    const isReached = runKind(node);
    nesting--;
    return isReached;
  }

  function runKind(node: Node): boolean {
    switch (node.type) {
      case "BlockStatement":
        return node.body.every(run);
      case "ExpressionStatement":
        evaluateNode(node.expression);
        return true;
      case "VariableDeclaration":
        if (isAmbient(node)) return true;
        for (const { id, init } of node.declarations)
          if (init) bind(id, assertType(evaluateNode(init), id));
          else if (node.kind !== "var") bind(id, [undefined]);
        return true;
      case "ClassDeclaration":
        if (!isAmbient(node)) evaluateClass(node);
        return true;
      case "FunctionDeclaration": {
        const variable = node.id && variables.get(node.id);
        if (variable) cellOf(variable);
        else makeFunction(node);
        return true;
      }
      case "ExportNamedDeclaration":
        if (node.declaration) {
          run(node.declaration);
          for (const variable of scopeManager.getDeclaredVariables(node.declaration))
            exported.add(variable);
        }
        for (const { local } of node.source ? [] : node.specifiers) {
          const variable = local.type === "Identifier" && variables.get(local);
          if (variable) exported.add(variable);
        }
        return true;
      case "ExportDefaultDeclaration": {
        const { declaration } = node;
        if (!/Declaration$/.test(declaration.type)) expose(evaluateNode(declaration as Expression));
        else if (!run(declaration as Node)) return false;
        for (const variable of scopeManager.getDeclaredVariables(declaration as Node))
          exported.add(variable);
        return true;
      }
      case "ReturnStatement":
        frame.returned.push(...(node.argument ? evaluateNode(node.argument) : [undefined]));
        return jump("function");
      case "ThrowStatement":
        risks++;
        evaluateNode(node.argument);
        return jump("try", "function");
      case "BreakStatement":
        return node.label ? jumpTo(node.label.name, "block") : jump("loop", "switch");
      case "ContinueStatement":
        return node.label ? jumpTo(node.label.name, "iteration") : jump("iteration");
      case "IfStatement": {
        const isTrue = unanimous(evaluateNode(node.test), truthOf);
        const paths = [node.consequent, node.alternate];
        const runPath = (path: Node | null | undefined) => !path || run(path);
        if (isTrue !== undefined) return runPath(paths[isTrue ? 0 : 1]);
        return state.branch(paths.map((path) => () => runPath(path)));
      }
      case "LabeledStatement":
        return region("block", node.label.name, () => run(node.body));
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
        return region("loop", undefined, () => {
          if (node.type === "ForStatement" && node.init) run(node.init);
          const runTest = () => {
            if (node.test) evaluateNode(node.test);
          };
          const pass = () => {
            if (node.type !== "DoWhileStatement") runTest();
            if (!iterate(node, () => run(node.body))) return false;
            if (node.type === "DoWhileStatement") runTest();
            else if (node.type === "ForStatement" && node.update) evaluateNode(node.update);
            return true;
          };
          state.repeat(() => [pass]);
          return true;
        });
      case "ForInStatement":
      case "ForOfStatement":
        return region("loop", undefined, () => runForEach(node));
      case "SwitchStatement":
        return region("switch", undefined, () => runSwitch(node));
      case "TryStatement":
        return runTry(node);
      default:
        if (isTypeSyntax(node) || isAmbient(node)) return true;
        if (/Statement$|Declaration$|Block$/.test(node.type)) evaluateChildren(node);
        else evaluateNode(node);
        return true;
    }
  }

  function region(kind: JumpTarget["kind"], label: string | undefined, body: Path): boolean {
    const { targets } = frame;
    return state.region((leave) => {
      const depth = targets.push({ kind, label, leave });
      const isReached = body();
      targets.length = depth - 1;
      return isReached;
    });
  }

  function jump(...kinds: JumpTarget["kind"][]): boolean {
    return leaveTo(({ kind }) => kinds.includes(kind));
  }

  function jumpTo(name: string, kind: JumpTarget["kind"]): boolean {
    return leaveTo((target) => target.kind === kind && target.label === name);
  }

  function leaveTo(matches: (target: JumpTarget) => boolean): boolean {
    return [...frame.targets].reverse().find(matches)?.leave() ?? false;
  }

  function iterate(loop: Node, body: Path): boolean {
    const { parent } = loop as Node & { parent?: Node };
    const label = parent?.type === "LabeledStatement" ? parent.label.name : undefined;
    return region("iteration", label, body);
  }

  function runForEach(node: ForInStatement | ForOfStatement): boolean {
    const items = evaluateNode(node.right);
    const target =
      node.left.type === "VariableDeclaration" ? node.left.declarations[0].id : node.left;
    const elements = node.type === "ForOfStatement" ? visibleElements(items) : undefined;
    if (elements)
      return elements.every((element) =>
        iterate(node, () => {
          bind(target, element);
          return run(node.body);
        }),
      );
    const pass = () =>
      iterate(node, () => {
        bind(target, [typed(target)]);
        return run(node.body);
      });
    state.repeat(() => [pass]);
    return true;
  }

  function runSwitch({ discriminant, cases }: SwitchStatement): boolean {
    const value = evaluateNode(discriminant);
    const starts: number[] = [];
    let isMatched = false;
    for (const [index, { test }] of cases.entries()) {
      if (!test || isMatched) continue;
      const isEqual = equality(value, evaluateNode(test));
      if (isEqual !== false) starts.push(index);
      isMatched = isEqual === true;
    }
    if (!isMatched) starts.push(cases.findIndex(({ test }) => !test));
    return state.branch(
      starts.map(
        (start) => () =>
          start < 0 || cases.slice(start).every(({ consequent }) => consequent.every(run)),
      ),
    );
  }

  function runTry({ block, handler, finalizer }: TryStatement): boolean {
    let isCompleted = false;
    const before = risks;
    region("try", undefined, () => {
      isCompleted = run(block);
      return isCompleted;
    });
    if (handler && !(isCompleted && risks === before)) {
      const handle = () => {
        if (handler.param) bind(handler.param, [typed(handler.param)]);
        return run(handler.body);
      };
      isCompleted = isCompleted ? state.branch([() => true, handle]) : handle();
    }
    return (!finalizer || run(finalizer)) && isCompleted;
  }

  // Entries

  /** Runs every function and class that code outside the file can reach, in any order. */
  function runEntries(): void {
    for (const variable of exported) expose(cellOf(variable).holds);
    const instances = new Map<AbstractObject, Value>();
    const entries = new Map<AbstractObject, Path>();
    state.repeat(() => {
      for (const [constructor, { node, prototype }] of classes) {
        if (instances.has(prototype)) continue;
        const instance = collect([true, false], (isMade) =>
          isMade ? construct(constructor, anyArguments, node) : [],
        );
        instances.set(prototype, instance);
      }
      for (const [method, { node, home }] of closures) {
        if (!exposed.has(method) && called.has(node)) continue;
        const self = (home && instances.get(home)) ?? [home ?? unseen];
        entries.set(method, () => {
          call(method, self, anyArguments, node);
          runJobs();
          return true;
        });
      }
      return [...entries.values()];
    });
  }

  const machine: Machine = {
    model,
    call,
    callPlatform,
    construct,
    isCertain: () => state.certain,
    isPromise: (thing) => thing instanceof AbstractObject && settlements.has(thing),
    make,
    makeArray,
    makePromise,
    typed,
    prototypesOf: realm.prototypesOf,
    setPrototype,
    visibleElements,
    setElements,
    afterwards,
    argumentsOf: (instance) => constructed.get(instance),
    document: createDocumentState(),
  };

  try {
    complete(() => runBody(ast.body, 0, undefined), undefined);
    runJobs();
    runEntries();
  } catch (error) {
    if (!(error instanceof OutOfSteps)) throw error;
    reads.clear();
    spreadLengths.clear();
  }
  return {
    readsAt(node) {
      const read = reads.get(node);
      const isEmpty =
        !read || !(read.described || read.program || read.members.size || read.kept.size);
      return isEmpty ? undefined : read;
    },
    spreadLength: (node) => spreadLengths.get(node),
  };
}

function isSameValue(a: Value, b: Value): boolean {
  return a.length === b.length && a.every((thing, index) => Object.is(thing, b[index]));
}

function entryOf<Key, Entry>(map: Map<Key, Entry>, key: Key, create: () => Entry): Entry {
  let entry = map.get(key);
  if (!entry) {
    entry = create();
    map.set(key, entry);
  }
  return entry;
}

/** Whether a built-in object holds the value that it has from the start. */
function isAtHome(value: Thing, holder: AbstractObject, key: string): boolean {
  if (!(value instanceof AbstractObject)) return false;
  const { home } = value.origin;
  return home?.holder === holder && home.key === key;
}

/** The truth value of one thing, unless only a type describes it. */
function truthOf(thing: Thing): boolean | undefined {
  if (thing === unseen) return undefined;
  if (!(thing instanceof AbstractObject)) return !!thing;
  return thing.origin.type && !thing.origin.invoke ? undefined : true;
}

/** The answer that everything an expression can hold agrees on. */
function unanimous(
  value: Value,
  answer: (thing: Thing) => boolean | undefined,
): boolean | undefined {
  const answers = new Set(value.map(answer));
  return answers.size === 1 ? [...answers][0] : undefined;
}

function equality([left, ...others]: Value, [right, ...more]: Value): boolean | undefined {
  if (others.length || more.length || left === unseen || right === unseen) return;
  if (left instanceof AbstractObject || right instanceof AbstractObject) return;
  return left === right;
}

/** The result of an operator on constants. */
function compute(operator: string, left: Value, right: Value): Thing {
  const isEqual = equality(left, right);
  if (isEqual === undefined) return unseen;
  const [[a], [b]] = [left, right];
  if (operator === "===" || operator === "==") return isEqual;
  if (operator === "!==" || operator === "!=") return !isEqual;
  if (typeof a === "string" && typeof b === "string" && operator === "+") return a + b;
  if (typeof a !== "number" || typeof b !== "number") return unseen;
  if (operator === "<") return a < b;
  if (operator === "<=") return a <= b;
  if (operator === ">") return a > b;
  return operator === ">=" ? a >= b : unseen;
}

function isAmbient(node: unknown): boolean {
  return !!(node as { declare?: boolean } | undefined)?.declare;
}

function isNode(value: unknown): value is Node {
  return typeof (value as Node | null)?.type === "string";
}
