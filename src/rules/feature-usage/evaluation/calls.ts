import type {
  CallExpression,
  Expression,
  Node,
  SpreadElement,
  TaggedTemplateExpression,
} from "estree";
import { unwrap } from "../../../util/ast";
import { type Child, type SourceIndex, wrapped } from "../source-index";
import { builtins } from "./builtins";
import type { Context, Frame } from "./frames";
import { maxCallDepth, maxRuns } from "./limits";
import type { Machine } from "./machine";
import type { Trace } from "./members";
import { AbstractObject, type Arguments, type Thing, type Value } from "./objects";
import { anyArguments, callEach } from "./operation";
import { unseen } from "./state";
import type { FunctionNode } from "./syntax";
import { type Callbacks, isVisibleFunction, reactionsTo } from "./web-builtins";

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
  /** What each function that is given away reads right after it is made. */
  private readonly early = new Map<Node, Trace>();
  /** The functions that a call in the region ran, so that the time of the call is known. */
  private readonly called = new Set<Node>();
  private isEarly = false;
  private depth = 0;
  private isCallingBack = false;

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
    if (this.machine.region.isInvolved(node) && isGivenAway(node as Child, this.machine.index))
      this.runEarly(object, node, home);
    return object;
  }

  /** Code that is not visible may call a function from the moment that it is made. */
  private runEarly(object: AbstractObject, node: FunctionNode, home?: AbstractObject): void {
    if (this.isEarly || this.early.has(node)) return;
    const { jobs, members, state } = this.machine;
    const { isLossy } = state;
    this.isEarly = true;
    jobs.isIdle = true;
    const path = () => {
      this.call(object, [home ?? unseen], anyArguments, node);
      // Whether the call happens is not known, so it leaves no trace but its reads.
      return false;
    };
    const trace = members.apart(() => state.apart(() => state.branch([() => true, path])));
    this.isEarly = false;
    jobs.isIdle = false;
    state.isLossy = isLossy;
    this.early.set(node, trace);
  }

  /** Counts the early reads of the functions that no visible call ran. */
  settle(): void {
    for (const [node, trace] of this.early)
      if (!this.called.has(node)) this.machine.members.include(trace);
  }

  /** The functions that code outside the file can call, or that no visible code called. */
  *entries(): Iterable<[AbstractObject, Closure]> {
    for (const [method, closure] of this.closures) {
      if (!this.machine.region.isInvolved(closure.node)) continue;
      if (this.exposed.has(method) || !this.runs.has(closure.node)) yield [method, closure];
    }
  }

  call(callee: Thing, self: Value, args: Arguments, at: Node): Value {
    this.machine.spend(1);
    if (this.depth >= maxCallDepth) {
      this.machine.giveUp(at);
      return this.skip(at);
    }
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
    const { heap, jobs, state } = this.machine;
    const given = values.flat();
    if (!isErrorMade(at)) state.noteRisk();
    this.expose(given);
    const callbacks: Callbacks[] = [{ self: unseen, callbacks: given.filter(isVisibleFunction) }];
    // A Web API runs a callback later, except for the `forEach` of its collections.
    if (isLanguage || this.isForEach(at)) this.mayCall(callbacks, at);
    else {
      this.mayCall(reactionsTo(this.machine, given, at), at);
      if (callbacks[0].callbacks.length) jobs.addTask(() => this.mayCall(callbacks, at));
    }
    return [heap.typed(at)];
  }

  private isForEach(at: Node): boolean {
    const callee = at.type === "CallExpression" ? unwrap(at.callee) : at;
    return callee.type === "MemberExpression" && this.machine.index.keyOf(callee) === "forEach";
  }

  /** A callback that itself gives away callbacks leaves them to the entries. */
  private mayCall(entries: readonly Callbacks[], at: Node): void {
    if (this.isCallingBack) {
      for (const { callbacks } of entries)
        for (const callback of callbacks) this.giveUpOn(callback);
      return;
    }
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
    const { classes, heap } = this.machine;
    for (const thing of value) {
      if (!(thing instanceof AbstractObject)) continue;
      const isKnown = this.closures.has(thing) || classes.has(thing);
      if (isKnown && !this.isEarly) this.exposed.add(thing);
      heap.loseElements(thing);
    }
  }

  /** Counts a run of a class initializer, which no call names. */
  noteRun(node: Node): void {
    this.runs.set(node, 1);
  }

  invoke(node: FunctionNode, closure: Frame, context: Context, args: Arguments, at: Node): Value {
    const { bindings, expressions, frames, jobs, region, sourceCode, statements } = this.machine;
    if (!node.body || !(region.has(node.body) || region.isInvolved(node))) return this.skip(at);
    const runs = this.runs.get(node) ?? 0;
    // An entry passes its own node. It always runs, so that every read in the region has a result.
    const isEndless = this.running.has(node) && !canEnd(args);
    const isRepeated = isEndless || (at !== node && runs >= maxRuns);
    if (node.generator || isRepeated) {
      if (region.isInvolved(node)) this.machine.giveUp(node);
      return this.skip(at);
    }
    if (!this.isEarly) this.runs.set(node, runs + 1);
    if (!this.isEarly && at !== node) this.called.add(node);
    const isInner = this.running.has(node);
    this.running.add(node);
    const scope = sourceCode.scopeManager.acquire(node, true);
    const activation = frames.activate(at, node, scope, closure, context);
    const pending = node.async ? jobs.makePromise(at) : undefined;
    frames.within(activation, () => {
      statements.complete(() => {
        bindings.bindParameters(node, args);
        if (node.body.type === "BlockStatement")
          return statements.runBody(node.body, pending?.settle);
        activation.returned.push(...expressions.evaluate(node.body));
        return false;
      }, pending?.settle);
    });
    if (!isInner) this.running.delete(node);
    return pending ? [pending.promise] : [...new Set(activation.returned)];
  }

  private giveUpOn(callback: Thing): void {
    const closure = callback instanceof AbstractObject ? this.closures.get(callback) : undefined;
    if (closure && this.machine.region.isInvolved(closure.node)) this.machine.giveUp(closure.node);
  }

  /** Leaves out a call. The declared type describes its result. */
  private skip(at: Node): Value {
    this.machine.state.noteRisk();
    return [this.machine.heap.vague(at)];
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
    const { classes, index, model } = this.machine;
    const callee = unwrap(node.callee);
    if (callee.type === "Super") {
      classes.initializeParent(this.evaluateArguments(node.arguments));
      return [undefined];
    }
    const { self, value } = this.evaluateCallee(callee);
    const args = this.evaluateArguments(node.arguments);
    const isEval = callee.type === "Identifier" && callee.name === "eval";
    if (isEval && !index.variableOf(callee)) this.evaluateCode(args.values[0] ?? []);
    const isOptional = value.includes(undefined) && value.length > 1;
    const callees = isOptional ? value : value.filter((thing) => thing !== undefined);
    return model.collect(callees, (thing) =>
      thing === undefined ? [undefined] : this.call(thing, self, args, node),
    );
  }

  evaluateTag({ quasi, tag }: TaggedTemplateExpression): Value {
    const { expressions, heap } = this.machine;
    const { self, value } = this.evaluateCallee(unwrap(tag));
    const given = quasi.expressions.map((expression) => expressions.evaluate(expression));
    const args = { values: [[heap.typed(quasi)], ...given], open: false };
    return callEach(this.machine, value, self, args, quasi);
  }

  private evaluateCallee(node: Node): { readonly self: Value; readonly value: Value } {
    const { expressions, members } = this.machine;
    if (node.type === "MemberExpression") return members.evaluate(node);
    return { self: [undefined], value: expressions.evaluate(node) };
  }

  /** `eval` can write anything, unless its code is visible and names nothing in the file. */
  private evaluateCode(code: Value): void {
    const { bindings, heap, tracked } = this.machine;
    const isHarmless = code.every(
      (text) =>
        typeof text === "string" &&
        !text.match(/[\w$]+/g)?.some((name) => tracked.has(name) || bindings.isDeclared(name)),
    );
    if (isHarmless) return;
    heap.forget(unseen);
    bindings.forget();
  }
}

/** Making an error to throw it does not throw another one. */
function isErrorMade(at: Node): boolean {
  if (at.type !== "NewExpression" || at.callee.type !== "Identifier") return false;
  return at.callee.name.endsWith("Error");
}

/** The names of methods that an operator or a built-in function calls. */
const implicitNames = ["toString", "valueOf", "toJSON", "handleEvent"];

/** Whether a function is an argument, alone or inside a literal, or a method that runs implicitly. */
function isGivenAway(node: Child, index: SourceIndex): boolean {
  const { parent } = node;
  if (parent.type === "Property" || (parent.type === "MethodDefinition" && parent.static)) {
    const key = index.keyOf(parent);
    if (key === null || key.startsWith("@@") || implicitNames.includes(key)) return true;
    if (parent.kind === "get" || parent.kind === "set") return true;
  }
  let outer = wrapped(node);
  if (outer.parent.type === "ArrayExpression") return true;
  if (outer.parent.type === "AssignmentExpression" && outer.parent.right === outer) {
    const key = index.keyOf(outer.parent.left as Node);
    return key !== null && /^on[a-z]/.test(key);
  }
  while (/^(?:Property|SpreadElement|(?:Array|Object)Expression)$/.test(outer.parent.type))
    outer = wrapped(outer.parent);
  const call = outer.parent;
  return /^(?:Call|New)Expression$/.test(call.type) && "callee" in call && call.callee !== outer;
}

/** Whether every argument is one known primitive, so that a test of them can end a recursion. */
function canEnd({ open, values }: Arguments): boolean {
  const isKnown = ([value, ...others]: Value) =>
    !others.length && (typeof value === "number" || typeof value === "string");
  return !open && values.length > 0 && values.every(isKnown);
}
