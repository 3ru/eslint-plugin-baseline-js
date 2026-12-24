import type { Caller } from "./callers";
import type { Closure } from "./calls";
import type { Frame } from "./frames";
import type { Gap } from "./gaps";
import { maxAlternatives } from "./limits";
import type { Machine } from "./machine";
import type { AbstractObject, Thing, Value } from "./objects";
import { anyArguments } from "./operation";
import { Cell, type Snapshot, union, unseen } from "./state";
import { reactionsTo } from "./web-builtins";

/** What the functions used when they ran in the middle of other code, and the state after that. */
interface Interruption {
  readonly used: Snapshot;
  version: number;
}

/**
 * Runs the functions of the file that code which is not visible can call, at the times when that
 * code can run: during a call that leaves the file, and after the file has run.
 */
export class Outside {
  /** What code that is not visible can call from now on. */
  private readonly given = new Map<AbstractObject, () => void>();
  /** What it can call as soon as the file waits. */
  private readonly published = new Map<AbstractObject, () => void>();
  private isRunning = false;
  /** The last run and the last turn. */
  private ran?: Interruption;
  private turned?: Interruption;
  /** What calls the functions. Their activations are other ones than those that they interrupt. */
  private readonly frame: Frame;

  constructor(private readonly machine: Machine) {
    this.frame = machine.frames.beside();
  }

  /** Whether code that is not visible can call a function now. */
  get isWaiting(): boolean {
    return this.given.size > 0;
  }

  /** Takes in a function that the file just made. */
  admit(method: AbstractObject, closure: Closure): void {
    const { region } = this.machine;
    this.admitCode(method, region.callerOf(closure.node), this.enter(method, closure));
  }

  /** Takes in an object of the file, and the code that a call or an iteration of it runs. */
  admitCode(object: AbstractObject, caller: Caller, code: () => void): void {
    if (caller === "anytime") this.giveCode(object, code);
    if (caller !== "later" || this.published.has(object)) return;
    this.published.set(object, code);
    this.renew();
  }

  /** Code that is not visible gets a function. */
  give(method: AbstractObject, closure: Closure): void {
    this.giveCode(method, this.enter(method, closure));
  }

  giveCode(object: AbstractObject, code: () => void): void {
    if (this.given.has(object)) return;
    this.given.set(object, code);
    this.renew();
  }

  /** The functions can do something else from here on, although they use the same values. */
  renew(): void {
    this.ran = this.turned = undefined;
  }

  /** Code that is not visible runs here. It may call what it has in any order, or nothing. */
  run(): void {
    if (!this.isDue) return;
    this.ran = this.interrupt(() => [...this.given.values()]);
  }

  /** Whether a run here can find something that the last one did not. */
  private get isDue(): boolean {
    return this.isWaiting && !this.isRunning && !this.isCovered(this.ran);
  }

  /** The event loop turns. Tasks may run, and everything that other code can call. */
  turn(tasks: readonly (() => void)[] = []): void {
    if (this.isRunning || (!tasks.length && this.isCovered(this.turned))) return;
    const codes = () => [...this.given.values(), ...this.published.values(), ...tasks];
    if (codes().length) this.turned = this.interrupt(codes);
  }

  /** The functions do the same again as long as nothing that they use has changed. */
  private isCovered(last: Interruption | undefined): boolean {
    const { state } = this.machine;
    if (!last || (last.version !== state.version && !state.isUnchanged(last.used))) return false;
    last.version = state.version;
    return true;
  }

  /** Runs functions in the middle of other code. While they run, no other function starts. */
  private interrupt(codes: () => readonly (() => void)[]): Interruption {
    const { frames, jobs, state } = this.machine;
    const run = () => this.repeat(() => codes().map((code) => () => jobs.apart(code)));
    this.isRunning = true;
    const used = Cell.observe(() => frames.within(this.frame, run));
    this.isRunning = false;
    return { used, version: state.version };
  }

  private repeat(codes: () => readonly (() => void)[]): void {
    this.machine.state.repeat(() =>
      codes().map((code) => () => {
        code();
        return true;
      }),
    );
  }

  /** Passes code that the region leaves out, because it touches none of the objects. */
  passOver(gap: Gap): void {
    const { calls, document, listeners, region } = this.machine;
    const isWaiting = listeners.isWaiting || document.customElements.size > 0;
    for (const code of isWaiting ? gap.firing : []) {
      const owner = region.callers.leavesFile(code) ? "unseen" : "web";
      calls.mayReact(reactionsTo(this.machine, [], code, owner), code);
    }
    if (this.isDue && gap.leavesFile) this.run();
  }

  /** Runs what other code can call once the file has run, in any order. */
  finish(roots: readonly (() => void)[]): void {
    const { calls, generators, jobs, state } = this.machine;
    const entries = new Map<Thing, () => void>();
    this.repeat(() => {
      this.makeInstances();
      for (const [object, code] of [...this.given, ...this.published]) entries.set(object, code);
      for (const [method, closure] of calls.entries())
        entries.set(method, this.enter(method, closure));
      for (const it of generators.unfinished()) entries.set(it, () => generators.exhaust(it));
      return [...roots, ...entries.values()].map((code) => () => {
        state.turn(code);
        jobs.run();
      });
    });
  }

  private enter(method: AbstractObject, { home, node }: Closure): () => void {
    return () => {
      this.machine.calls.call(method, this.selfOf(home), anyArguments, node);
    };
  }

  // Instances

  /** An object of each class, as other code can make it. */
  private readonly instances = new Map<AbstractObject, Value>();

  private makeInstances(): void {
    const { classes, model } = this.machine;
    for (const [constructor, { node, prototype }] of classes.entries())
      if (!this.instances.has(prototype))
        this.instances.set(
          prototype,
          model.collect([true, false], (isMade) =>
            isMade ? classes.construct(constructor, anyArguments, node) : [],
          ),
        );
  }

  private selfOf(home: AbstractObject | undefined): Value {
    if (!home) return [unseen];
    const made = this.machine.classes.madeWith(home);
    const instances = union([this.instances.get(home) ?? [], made]);
    if (instances.length > maxAlternatives) return [unseen];
    return instances.length ? instances : [home];
  }
}
