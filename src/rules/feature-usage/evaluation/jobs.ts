import type { Node } from "estree";
import type { Machine } from "./machine";
import { AbstractObject, type Origin, type Thing, type Value } from "./objects";
import { undefinedValue } from "./operation";
import { union, unseen } from "./state";

/** What a promise can settle to. A flag is unknown if code decides it that is not visible. */
interface Outcome {
  readonly result: Value;
  readonly isFulfilled: boolean | undefined;
  readonly isRejected: boolean | undefined;
}

interface Settlement {
  result: Value;
  isFulfilled: boolean;
  isRejected: boolean | undefined;
  readonly waiting: (() => void)[];
}

/** The ways to settle a promise. More than one of them can happen, on different paths. */
export interface Settlers {
  readonly settle: (value: Value) => void;
  readonly reject: () => true;
  /** Notes that the promise may be rejected. */
  readonly doubt: () => void;
  /** The functions that settle the promise with their argument, and that reject it. */
  readonly makeSettlers: () => readonly Value[];
}

/** Owns the promises, and the code that runs after the current statement list. */
export class Jobs {
  private readonly settlements = new Map<AbstractObject, Settlement>();
  private jobs: (() => void)[] = [];
  /** Callbacks of Web APIs. Each runs after every queued job. */
  private tasks: (() => void)[] = [];

  constructor(private readonly machine: Machine) {}

  addTask(task: () => void): void {
    this.tasks.push(task);
  }

  private settlementOf(thing: Thing): Settlement | undefined {
    return thing instanceof AbstractObject ? this.settlements.get(thing) : undefined;
  }

  isPromise(thing: Thing): boolean {
    return this.settlementOf(thing) !== undefined;
  }

  /** What a promise gives whoever has it. */
  resultOf(thing: Thing): Value {
    return this.settlementOf(thing)?.result ?? [];
  }

  makePromise(site: Node): Settlers & { readonly promise: AbstractObject } {
    const { heap, identity, types } = this.machine;
    const type = () => types.typeAt(site);
    const promise = heap.make(site, { type, iface: "Promise" }, "promise");
    const settlement: Settlement = {
      ...{ result: [], waiting: [] },
      ...{ isFulfilled: false, isRejected: false },
    };
    this.settlements.set(promise, settlement);
    const settle = (value: Value) => {
      settlement.isFulfilled = true;
      settlement.result = union([settlement.result, value]);
      if (identity.isLost(promise)) identity.lose(value);
      this.release(settlement);
    };
    const reject = (): true => {
      settlement.isRejected = true;
      this.release(settlement);
      return true;
    };
    const doubt = () => {
      settlement.isRejected ||= undefined;
    };
    /** Takes over the outcome of another promise. */
    const adopt = (value: Value) => {
      const { result, isFulfilled, isRejected } = this.outcomeOf(value);
      if (isFulfilled !== false) settle(result);
      if (isRejected) reject();
      else if (isRejected === undefined) doubt();
    };
    const resolve = (value: Value) => {
      // https://tc39.es/ecma262/#sec-newpromiseresolvethenablejob
      if (value.some((thing) => this.isPromise(thing)))
        this.queue(1, () => this.afterwards(value, () => adopt(value)));
      else settle(value);
    };
    const makeSettlers = () =>
      [resolve, reject].map((action, index): Value => {
        const invoke: Origin["invoke"] = (_self, { values: [result = undefinedValue] }) => {
          action(result);
          return undefinedValue;
        };
        return [heap.make(site, { type: () => undefined, invoke }, `settler ${index}`)];
      });
    return { promise, reject, doubt, settle: resolve, makeSettlers };
  }

  private release({ waiting }: Settlement): void {
    this.jobs.push(...waiting.splice(0));
  }

  /** Runs a job after as many turns of the queue. */
  queue(turns: number, job: () => void): void {
    this.jobs.push(turns > 1 ? () => this.queue(turns - 1, job) : job);
  }

  outcomeOf(value: Value): Outcome {
    const outcomes = value.map((thing): Outcome => {
      const plain: Outcome = { result: [thing], isFulfilled: true, isRejected: false };
      const { result, isFulfilled, isRejected } = this.settlementOf(thing) ?? plain;
      const isKnown = (isFulfilled || isRejected) && !result.some((it) => this.mayWait(it));
      if (isKnown) return { result, isFulfilled, isRejected };
      return { result: union([result, [unseen]]), isFulfilled: undefined, isRejected: undefined };
    });
    return {
      result: union(outcomes.map(({ result }) => result)),
      isFulfilled: either(outcomes.map(({ isFulfilled }) => isFulfilled)),
      isRejected: either(outcomes.map(({ isRejected }) => isRejected)),
    };
  }

  /** Whether a value that no visible code settles can have a `then` method. */
  private mayWait(thing: Thing): boolean {
    const { types } = this.machine;
    if (!(thing instanceof AbstractObject)) return thing === unseen;
    if (thing.oneOf) return thing.oneOf.holds.some((one) => this.mayWait(one));
    if (thing.knownBy === "place" || thing.origin.isMethod || !thing.origin.type) return false;
    const type = thing.origin.type();
    return !type || types.isAny(type) || types.placementOf(type, "then") !== undefined;
  }

  /** What an `await` gives after the value has settled. A rejection is an exception there. */
  receive(value: Value, node: Node): Value {
    const { heap, state } = this.machine;
    const { result, isFulfilled, isRejected } = this.outcomeOf(value);
    if (isRejected === undefined) state.noteRisk();
    else if (isRejected) {
      const paths = [() => state.raise(), ...(isFulfilled === false ? [] : [() => true])];
      if (!state.branch(paths)) state.depart();
    }
    return result.length
      ? result.map((it) => (it === unseen ? heap.typed(node) : it))
      : [heap.typed(node)];
  }

  /** Queues a job for a number of turns after the promises among the values have settled. */
  afterwards(value: Value, job: () => void, turns = 1): void {
    const { state } = this.machine;
    const mark = state.isUnconditional ? undefined : state.mark();
    const queued = () => {
      const pending = this.pendingIn(value);
      if (pending) return void pending.waiting.push(queued);
      this.passTime(value);
      if (mark) state.resume(mark, job);
      else job();
    };
    const start = turns > 1 ? () => this.queue(turns - 1, queued) : queued;
    const pending = this.pendingIn(value);
    if (pending) pending.waiting.push(start);
    else this.jobs.push(start);
  }

  /** Lets the event loop turn while a value settles, unless visible code settles it. */
  passTime(value: Value): void {
    const givenBy = (thing: Thing): Value => this.settlementOf(thing)?.result ?? [thing];
    const isLong = value.flatMap(givenBy).some((thing) => this.mayWait(thing));
    if (isLong) this.machine.outside.turn(this.tasks);
  }

  /** A promise among some values that nothing has settled yet. */
  private pendingIn(value: Value): Settlement | undefined {
    for (const thing of value) {
      const settlement = this.settlementOf(thing);
      if (settlement && !isSettled(settlement)) return settlement;
    }
  }

  /** Runs what waits, to the end of the program. */
  run(): void {
    do this.drain();
    while (this.settlePending());
  }

  /** Runs code, and then what it queued. What waits already goes on waiting. */
  apart(action: () => void): void {
    const { jobs, tasks } = this;
    [this.jobs, this.tasks] = [[], []];
    try {
      this.machine.state.turn(action);
      this.drain();
    } finally {
      [this.jobs, this.tasks] = [jobs, tasks];
    }
  }

  private drain(): void {
    const { outside, state } = this.machine;
    for (;;) {
      const job = this.jobs.shift();
      const task = job ? undefined : this.tasks.shift();
      if (task) outside.turn();
      const next = job ?? task;
      if (!next) return;
      state.turn(next);
    }
  }

  /** A promise that no visible code settles still settles some time. */
  private settlePending(): boolean {
    for (const settlement of this.settlements.values()) {
      if (isSettled(settlement) || !settlement.waiting.length) continue;
      this.machine.outside.turn();
      settlement.isFulfilled = true;
      settlement.isRejected = undefined;
      settlement.result = [unseen];
      this.release(settlement);
      return true;
    }
    return false;
  }
}

function isSettled({ isFulfilled, isRejected }: Settlement): boolean {
  return isFulfilled || isRejected === true;
}

/** Whether one of the flags is set. Unknown if only an unknown one can be. */
function either(flags: readonly (boolean | undefined)[]): boolean | undefined {
  return flags.includes(true) || (flags.includes(undefined) ? undefined : false);
}
