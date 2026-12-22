import type { Node } from "estree";
import type { Machine } from "./machine";
import { AbstractObject, type Thing, type Value } from "./objects";
import { union, unseen } from "./state";

interface Settlement {
  isSettled: boolean;
  result: Value;
  readonly waiting: (() => void)[];
}

/** Owns the promises, and the code that runs after the current statement list. */
export class Jobs {
  private readonly settlements = new Map<AbstractObject, Settlement>();
  private readonly jobs: (() => void)[] = [];
  /** Callbacks of Web APIs. Each runs after every queued job. */
  private readonly tasks: (() => void)[] = [];

  /** Whether the current code runs only to see what it reads, so that it starts nothing. */
  isIdle = false;

  constructor(private readonly machine: Machine) {}

  addTask(task: () => void): void {
    if (!this.isIdle) this.tasks.push(task);
  }

  private settlementOf(thing: Thing): Settlement | undefined {
    return thing instanceof AbstractObject ? this.settlements.get(thing) : undefined;
  }

  isPromise(thing: Thing): boolean {
    return this.settlementOf(thing) !== undefined;
  }

  makePromise(site: Node) {
    const { heap, types } = this.machine;
    const promise = heap.make(site, { type: () => types.typeAt(site) }, "promise");
    const settlement: Settlement = { isSettled: false, result: [], waiting: [] };
    this.settlements.set(promise, settlement);
    return { promise, settle: (value: Value) => this.settle(settlement, value) };
  }

  /** What a value settles to, once the promises in it have settled. */
  settledValue(value: Value): Value {
    return union(
      value.map((thing) => {
        const settlement = this.settlementOf(thing);
        if (settlement) return settlement.result;
        return thing instanceof AbstractObject && thing.origin.type ? [unseen] : [thing];
      }),
    );
  }

  /** Queues a job for the time when the promises among the values have settled. */
  afterwards(value: Value, job: (settled: Value) => void): void {
    if (this.isIdle) return;
    const { model, state } = this.machine;
    const isCertain = state.certain;
    const queued = () =>
      model.each(isCertain ? [true] : [true, false], (isQueued) => {
        if (isQueued) job(this.settledValue(value));
      });
    const pending = value
      .map((thing) => this.settlementOf(thing))
      .find((it) => it && !it.isSettled);
    if (pending) pending.waiting.push(queued);
    else this.jobs.push(queued);
  }

  run(): void {
    for (;;) {
      const job = this.jobs.shift() ?? this.tasks.shift();
      if (job) job();
      else if (!this.settlePending()) return;
    }
  }

  private settle(settlement: Settlement, value: Value): void {
    if (this.isIdle) return;
    settlement.isSettled = true;
    settlement.result = union([settlement.result, value]);
    this.jobs.push(...settlement.waiting.splice(0));
  }

  /** A promise that no visible code settles still settles some time. */
  private settlePending(): boolean {
    for (const settlement of this.settlements.values()) {
      if (settlement.isSettled || !settlement.waiting.length) continue;
      this.settle(settlement, [unseen]);
      return true;
    }
    return false;
  }
}
