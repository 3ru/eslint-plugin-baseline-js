import type { SourceCode } from "eslint";
import type { Node } from "estree";
import type { PlatformTypes } from "../platform-types";
import type { SourceIndex } from "../source-index";
import { Bindings } from "./bindings";
import { Calls } from "./calls";
import { Classes } from "./classes";
import { Expressions } from "./expressions";
import { Frames } from "./frames";
import { Generators } from "./generators";
import { Heap } from "./heap";
import { Identity } from "./identity";
import { Jobs } from "./jobs";
import { maxNesting, maxSteps } from "./limits";
import { Listeners } from "./listeners";
import { Members } from "./members";
import { createObjectModel, type ObjectModel } from "./objects";
import { Outside } from "./outside";
import { Passes } from "./passes";
import { Protocols } from "./protocols";
import { createRealm } from "./realm";
import type { Region } from "./region";
import { State } from "./state";
import { Statements } from "./statements";
import { Tasks } from "./tasks";
import { createDocumentState } from "./web-builtins";

export class OutOfSteps extends Error {}

/**
 * An interpreter that runs a region of a file over sets of values. Each part owns one kind of state
 * and reaches the others through the machine.
 */
export class Machine {
  readonly state: State;
  readonly realm: ReturnType<typeof createRealm>;
  /** The internal methods of objects. */
  readonly model: ObjectModel;
  readonly document = createDocumentState();

  readonly frames: Frames;
  readonly sourceCode: SourceCode;
  readonly heap: Heap;
  readonly identity: Identity;
  readonly members: Members;
  readonly bindings: Bindings;
  readonly calls: Calls;
  readonly classes: Classes;
  readonly jobs: Jobs;
  readonly listeners: Listeners;
  readonly outside: Outside;
  readonly protocols: Protocols;
  readonly generators: Generators;
  readonly expressions: Expressions;
  readonly statements: Statements;
  readonly tasks: Tasks;
  readonly passes: Passes;

  private steps = maxSteps;
  /** How many expressions and statements are under way. */
  private nesting = 0;

  constructor(
    readonly index: SourceIndex,
    readonly types: PlatformTypes,
    readonly region: Region,
    /** The names of members that a copy has to account for. */
    readonly tracked: ReadonlySet<string>,
    /** The names of the members that a browser of the target may lack. */
    optional: ReadonlySet<string>,
  ) {
    this.sourceCode = index.sourceCode;
    this.state = new State(this.spend);
    this.frames = new Frames(this);
    this.heap = new Heap(this);
    this.identity = new Identity(this);
    this.members = new Members(this);
    this.bindings = new Bindings(this);
    this.calls = new Calls(this);
    this.classes = new Classes(this);
    this.jobs = new Jobs(this);
    this.listeners = new Listeners(this);
    this.outside = new Outside(this);
    this.protocols = new Protocols(this);
    this.generators = new Generators(this);
    this.expressions = new Expressions(this);
    this.statements = new Statements(this);
    this.tasks = new Tasks(this);
    this.passes = new Passes(this);
    this.realm = createRealm(
      types,
      tracked,
      optional,
      {
        adopt: (...object) => this.heap.adopt(...object),
      },
      this.identity,
      (type) => this.classes.prototypeOf(type),
    );
    this.model = createObjectModel(
      this.state,
      this.realm,
      this.identity,
      (callee, self, args, at) => this.calls.call(callee, self, args, at),
    );
  }

  readonly spend = (count: number): void => {
    this.steps -= count;
    if (this.steps < 0) throw new OutOfSteps();
  };

  /**
   * Notes that a part of the region did not run. The declared types answer for what it reads, and
   * what it may write is unknown from here on.
   */
  giveUp(part: Node): void {
    const { code, leavesFile, restored } = this.region.effectsOf(part);
    for (const node of code) this.members.skip(node);
    if (restored === "any") this.heap.forget("now");
    else for (const name of restored) this.heap.mayRestore(name);
    this.bindings.forget(code);
    if (leavesFile) this.outside.run();
  }

  /** Starts an expression or a statement, unless too many enclose it. */
  enter(node: Node): boolean {
    this.spend(1);
    if (this.nesting >= maxNesting) {
      this.giveUp(node);
      return false;
    }
    this.nesting++;
    return true;
  }

  leave(): void {
    this.nesting--;
  }
}
