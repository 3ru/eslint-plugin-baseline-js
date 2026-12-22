import type { CallExpression, Expression, Node, SpreadElement } from "estree";
import { unwrap } from "../../../util/ast";
import { builtins } from "./builtins";
import type { Context, Frame } from "./frames";
import type { Machine } from "./machine";
import { AbstractObject, type Arguments, type Thing, type Value } from "./objects";
import { anyArguments } from "./operation";
import { unseen } from "./state";
import type { FunctionNode } from "./syntax";
import { type Callbacks, isVisibleFunction, reactionsTo } from "./web-builtins";

const maxCallDepth = 8;
const maxRuns = 12;

interface Closure {
  readonly node: FunctionNode;
  readonly home: AbstractObject | undefined;
}

/** Owns the functions of the file, their runs, and what each call passes. */
export class Calls {
  private readonly closures = new Map<AbstractObject, Closure>();
  /** The functions and classes that code outside the file can call. */
  private readonly exposed = new Set<AbstractObject>();
  /** How many times each function ran. */
  private readonly runs = new Map<Node, number>();
  private readonly running = new Set<Node>();
  private readonly spreadLengths = new Map<SpreadElement, number | undefined>();
  private depth = 0;
  private isCallingBack = false;
  /** Counts the operations that may throw. */
  risks = 0;

  constructor(private readonly machine: Machine) {}

  isClosure(thing: Thing): boolean {
    return thing instanceof AbstractObject && this.closures.has(thing);
  }

  makeFunction(node: FunctionNode, home?: AbstractObject): AbstractObject {
    const { frames, heap, model, types } = this.machine;
    const closure = frames.current;
    const isArrow = node.type === "ArrowFunctionExpression";
    const object = heap.make(node, {
      type: () => types.typeAt(node),
      invoke: (self, args, at) =>
        this.invoke(node, closure, isArrow ? closure : { self, home }, args, at),
    });
    this.closures.set(object, { node, home });
    if (!isArrow) {
      const prototype = heap.make(node, {}, "prototype");
      model.define(prototype, "constructor", { value: [object], writable: true });
      model.define(object, "prototype", { value: [prototype], writable: true });
    }
    return object;
  }

  /** The functions that code outside the file can call, or that no visible code called. */
  *entries(): Iterable<[AbstractObject, Closure]> {
    for (const [method, closure] of this.closures)
      if (this.exposed.has(method) || !this.runs.has(closure.node)) yield [method, closure];
  }

  call(callee: Thing, self: Value, args: Arguments, at: Node): Value {
    this.machine.spend(1);
    this.risks++;
    if (this.depth >= maxCallDepth) return [this.machine.heap.typed(at)];
    this.depth++;
    const result = this.enter(callee, self, args, at);
    this.depth--;
    return result;
  }

  private enter(callee: Thing, self: Value, args: Arguments, at: Node): Value {
    if (!(callee instanceof AbstractObject)) return this.callUnseen(args, at);
    const { invoke, builtin = "", member, type, isLanguage = false } = callee.origin;
    if (invoke) return invoke(self, args, at);
    const operation = builtins.get(builtin);
    if (operation) return operation(this.machine, { self, args, at });
    const given = { ...args, values: [self, ...args.values] };
    const isGiven = args.values.flat().some((thing) => thing instanceof AbstractObject);
    if (isGiven && !member && !this.machine.types.isPlatformFunction(type?.()))
      return this.callUnseen(args, at);
    return this.callPlatform(given, at, isLanguage);
  }

  private callUnseen(args: Arguments, at: Node): Value {
    const result = this.callPlatform(args, at, true);
    this.disclose(args.values.flat());
    return result;
  }

  /** Code that is not visible may have written any member of the platform objects that it gets. */
  disclose(value: Value, seen = new Set<Thing>()): void {
    for (const thing of value) {
      if (!(thing instanceof AbstractObject) || seen.has(thing)) continue;
      seen.add(thing);
      if (thing.origin.type || thing.prototype) this.machine.model.hide(thing);
      else
        for (const { holds } of thing.properties.values())
          for (const slot of holds)
            if (typeof slot === "object" && "value" in slot) this.disclose([slot.value], seen);
    }
  }

  /**
   * Platform code leaves the members of its arguments alone. ECMAScript functions may run a function
   * that they get. Web APIs run it from a later task.
   */
  callPlatform({ values }: Arguments, at: Node, isLanguage: boolean): Value {
    const { heap, jobs } = this.machine;
    const given = values.flat();
    this.expose(given);
    const callbacks: Callbacks[] = [{ self: unseen, callbacks: given.filter(isVisibleFunction) }];
    if (isLanguage) this.mayCall(callbacks, at);
    else {
      this.mayCall(reactionsTo(this.machine, given, at), at);
      if (callbacks[0].callbacks.length) jobs.addTask(() => this.mayCall(callbacks, at));
    }
    return [heap.typed(at)];
  }

  /** A callback that itself gives away callbacks leaves them to the entries. */
  private mayCall(entries: readonly Callbacks[], at: Node): void {
    if (this.isCallingBack) return;
    this.isCallingBack = true;
    const paths = entries.flatMap(({ self, callbacks }) =>
      callbacks.map((callback) => () => {
        this.call(callback, [self], anyArguments, at);
        return true;
      }),
    );
    if (paths.length) this.machine.state.branch([() => true, ...paths]);
    this.isCallingBack = false;
  }

  expose(value: Value): void {
    const { classes, state } = this.machine;
    for (const thing of value) {
      if (!(thing instanceof AbstractObject)) continue;
      if (this.closures.has(thing) || classes.has(thing)) this.exposed.add(thing);
      if (thing.elements.holds[0] !== unseen) state.write(thing.elements, [unseen]);
    }
  }

  /** Counts a run of a class initializer, which no call names. */
  noteRun(node: Node): void {
    this.runs.set(node, 1);
  }

  invoke(node: FunctionNode, closure: Frame, context: Context, args: Arguments, at: Node): Value {
    const { bindings, expressions, frames, jobs, sourceCode, state, statements } = this.machine;
    const runs = this.runs.get(node) ?? 0;
    // An entry passes its own node. It always runs, so that every read in the file has a result.
    const isRepeated = !state.certain && at !== node && runs >= maxRuns;
    if (node.generator || !node.body || this.running.has(node) || isRepeated)
      return this.callUnseen(args, at);
    this.runs.set(node, runs + 1);
    this.running.add(node);
    const scope = sourceCode.scopeManager.acquire(node, true);
    const activation = frames.activate(at, node, scope, closure, context);
    const pending = node.async ? jobs.makePromise(at) : undefined;
    frames.within(activation, () => {
      statements.complete(() => {
        bindings.bindParameters(node.params, args);
        if (node.body.type === "BlockStatement")
          return statements.runBody(node.body.body, 0, pending?.settle);
        activation.returned.push(...expressions.evaluate(node.body));
        return false;
      }, pending?.settle);
    });
    this.running.delete(node);
    return pending ? [pending.promise] : [...new Set(activation.returned)];
  }

  evaluateArguments(nodes: readonly (Expression | SpreadElement | null)[]): Arguments {
    const { expressions, heap } = this.machine;
    const values: Value[] = [];
    for (const node of nodes) {
      if (node?.type !== "SpreadElement") {
        values.push(node ? expressions.evaluate(node) : [undefined]);
        continue;
      }
      const given = expressions.evaluate(node.argument);
      const elements = heap.visibleElements(given) ?? heap.tupleElements(given);
      const known = this.spreadLengths.has(node) ? this.spreadLengths.get(node) : elements?.length;
      this.spreadLengths.set(node, known === elements?.length ? known : undefined);
      if (!elements) return { values, open: true };
      values.push(...elements);
    }
    return { values, open: false };
  }

  /** How many arguments or elements a spread gives, if every run agrees. */
  spreadLength(node: SpreadElement): number | undefined {
    return this.spreadLengths.get(node);
  }

  evaluate(node: CallExpression): Value {
    const { bindings, classes, expressions, members, model } = this.machine;
    const callee = unwrap(node.callee);
    if (callee.type === "Super") {
      classes.initializeParent(this.evaluateArguments(node.arguments));
      return [undefined];
    }
    const { self, value } =
      callee.type === "MemberExpression"
        ? members.evaluate(callee)
        : { self: [undefined], value: expressions.evaluate(callee) };
    const args = this.evaluateArguments(node.arguments);
    const isEval = callee.type === "Identifier" && callee.name === "eval";
    if (isEval && !bindings.definedBy(callee)) this.evaluateCode(args.values[0] ?? []);
    const isOptional = value.includes(undefined) && value.length > 1;
    const callees = isOptional ? value : value.filter((thing) => thing !== undefined);
    return model.collect(callees, (thing) =>
      thing === undefined ? [undefined] : this.call(thing, self, args, node),
    );
  }

  /** `eval` can write anything, unless its code is visible and names nothing in the file. */
  private evaluateCode(code: Value): void {
    const { bindings, frames, heap, state, tracked } = this.machine;
    const names: readonly string[] = code.join().match(/[\w$]+/g) ?? [];
    const isVisible = code.every((item) => typeof item === "string");
    if (isVisible && !names.some((name) => tracked.has(name) || bindings.isDeclared(name))) return;
    heap.forget();
    for (let owner: Frame | undefined = frames.current; owner; owner = owner.parent)
      for (const [{ defs }, cell] of owner.memory.variables)
        if (defs[0].type !== "Variable" || defs[0].parent.kind !== "const")
          state.write(cell, [unseen]);
  }
}
