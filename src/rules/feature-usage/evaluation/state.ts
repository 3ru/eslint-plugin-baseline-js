import { entryOf } from "../memoize";
import { maxAlternatives, maxRounds } from "./limits";

/** What a location holds when no visible code decides it. */
export const unseen = Symbol("unseen");

/** A location and everything it may hold. Paths that meet leave the union of what each wrote. */
export class Cell<T> {
  /** The locations that the code under observation uses. */
  private static used?: Set<Cell<unknown>>;

  /** Set once paths left too many alternatives. From then on every join gives one. */
  isWide = false;
  /** Whether a condition knows what the cell held on each side. Then every write is a new list. */
  isSplit = false;
  /** Whether code that does not run here may write the location at any time. */
  isOpen: boolean;
  /** Whether only the activation that has the location can read it. */
  readonly isPrivate: boolean;

  constructor(
    private held: readonly T[],
    /** Holds something while the object that owns the location exists. */
    readonly owner?: Cell<true>,
    { isOpen = false, isPrivate = false }: Partial<Pick<Cell<T>, "isOpen" | "isPrivate">> = {},
  ) {
    this.isOpen = isOpen;
    this.isPrivate = isPrivate;
  }

  get holds(): readonly T[] {
    Cell.used?.add(this);
    return this.held;
  }

  set holds(holds: readonly T[]) {
    this.held = holds;
  }

  /** Runs code and gives what each location that it used holds afterwards. */
  static observe(action: () => void): Snapshot {
    const { used } = Cell;
    const found = new Set<Cell<unknown>>();
    Cell.used = found;
    try {
      action();
    } finally {
      Cell.used = used;
    }
    return new Map([...found].map((cell) => [cell, cell.held]));
  }

  /** One alternative that stands for too many of them, if there is such a one. */
  summaryOf(_holds: readonly T[]): T | undefined {
    return undefined;
  }
}

/** What the paths left in a cell on which a condition was true, or false, before they met. */
interface Split {
  readonly joined: readonly unknown[];
  readonly whenTrue: readonly unknown[];
  readonly whenFalse: readonly unknown[];
}

/**
 * The truth value of a variable until something writes the variable. A second test of it brings
 * back what the paths of the first one had left.
 */
export class Condition extends Cell<boolean> {
  /** Each list that it holds stands for one time between two writes. */
  override isSplit = true;
  /** The splits of the last join, which count while the condition holds the same list. */
  splits?: { readonly at: readonly boolean[]; readonly cells: ReadonlyMap<Cell<unknown>, Split> };

  constructor() {
    super([true, false]);
  }
}

/**
 * Holds on the paths that wait for a job. Every job has one of its own, so another round of a loop
 * that queues a job leaves the state as it was.
 */
export class Mark extends Condition {
  constructor() {
    super();
    this.holds = [false];
  }
}

/** Runs statements and returns whether control reaches the statement after them. */
export type Path = () => boolean;

export type Snapshot = ReadonlyMap<Cell<unknown>, readonly unknown[]>;

interface Change {
  readonly cell: Cell<unknown>;
  readonly before: readonly unknown[];
  readonly version: number;
}

/** Code whose exceptions go no further. */
interface Attempt {
  readonly start: number;
  /** The states in which an exception arrives. */
  readonly arrivals: Snapshot[];
  /** What a call matters for that may or may not throw. */
  readonly risk: Risk;
  /** The last change before such a call. */
  notedAt?: number;
}

/**
 * Whether a possible exception arrives like a certain one, because the file handles it. A function
 * takes note of it instead. Without either nobody can tell that code did not run.
 */
export type Risk = "arrives" | (() => void) | undefined;

/** Ends a path from within an expression, which has no other way to say that nothing follows it. */
const departure = Symbol("departure");

/** The sets are small, and most of them hold what the first one holds. */
export function union<T>([first = [], ...others]: readonly (readonly T[])[]): readonly T[] {
  let result = first;
  for (const set of others)
    for (const item of set) if (!result.includes(item)) result = [...result, item];
  return result;
}

/** Whether a variable or a property holds a number. */
function isNumeric(item: unknown): boolean {
  const value = typeof item === "object" && item && "value" in item ? item.value : item;
  return typeof value === "number";
}

/** Every cell of the program, with a log that lets several paths start from the same point. */
export class State {
  private log: Change[] = [];
  private forks = 0;
  /** The forks and the constructs around the current turn. */
  private outer = { forks: 0, exits: 0 };
  /** The states in which paths have left each region and each attempt under way. */
  private exits: Snapshot[][] = [];
  private attempts: Attempt[] = [];
  /** Grows with every change of a cell. */
  private changes = 0;
  /** What locations held before they became unknown. A value that nothing identifies may be one. */
  readonly lost = new Set<unknown>();
  /** A number for each state. What only one activation can read does not count. */
  version = 0;
  private versions = 0;
  /** For what a location holds on one side of a condition, what it holds on both. */
  private readonly narrowed = new WeakMap<readonly unknown[], readonly unknown[]>();

  constructor(readonly spend: (steps: number) => void) {}

  /** Whether the current statement runs on every path that reaches this point. */
  get certain(): boolean {
    return this.forks === 0;
  }

  /** In how many branches the current statement is. */
  get depth(): number {
    return this.forks;
  }

  /** Whether the current statement runs on every path of its turn. */
  get isUnconditional(): boolean {
    const { forks, exits } = this.outer;
    return this.forks === forks && this.exits.slice(exits).every((left) => !left.length);
  }

  write<T>(cell: Cell<T>, holds: readonly T[]): void {
    const next = cell.isOpen ? (union<unknown>([holds, [unseen]]) as readonly T[]) : holds;
    const isSame = isSameSet(cell.holds, next);
    if (isSame && !cell.isSplit) return;
    this.spend(1);
    this.changes++;
    this.log.push({ cell, before: cell.holds, version: this.version });
    if (!cell.isPrivate && !isSame) this.version = ++this.versions;
    cell.holds = next;
  }

  /** Lets code that does not run here write a location from now on. */
  open(cell: Cell<unknown>): void {
    cell.isOpen = true;
    this.write(cell, cell.holds);
  }

  /**
   * Whether the locations of a snapshot hold what they held. Code that uses an object or a variable
   * which does not exist now makes it first.
   */
  isUnchanged(snapshot: Snapshot): boolean {
    this.spend(1);
    return [...snapshot].every(([cell, holds]) => {
      if (cell instanceof Mark) return true;
      const isMade = cell.holds.length > 0 && cell.owner?.holds.length !== 0;
      return !isMade || isSameSet(cell.holds, holds);
    });
  }

  /** Runs code that belongs to no path, so that what it writes stays on every one of them. */
  apart(action: () => void): void {
    const { attempts, exits, forks, log, outer } = this;
    this.attempts = [];
    this.exits = [];
    this.log = [];
    this.forks = 0;
    this.outer = { forks: 0, exits: 0 };
    this.follow(() => {
      action();
      return true;
    });
    this.attempts = attempts;
    this.exits = exits;
    this.log = log;
    this.forks = forks;
    this.outer = outer;
  }

  /** Ends the current path. What follows the expression does not run. */
  depart(): never {
    throw departure;
  }

  private follow(path: Path): boolean {
    try {
      return path();
    } catch (error) {
      if (error !== departure) throw error;
      return false;
    }
  }

  /** Runs code that no code waits for. An exception ends it, and what it wrote before stays. */
  turn(code: () => void): void {
    const { outer } = this;
    this.outer = { forks: this.forks, exits: this.exits.length };
    const run = () => {
      code();
      return true;
    };
    this.attempt(run, () => true);
    this.outer = outer;
  }

  /** Runs the rest of the path for one truth value of a condition. */
  assume(condition: Condition, isTrue: boolean): void {
    if (condition.holds.length === 1) return;
    const { splits, holds } = condition;
    this.write(condition, [isTrue]);
    if (splits?.at !== holds) return;
    for (const [cell, { joined, whenTrue, whenFalse }] of splits.cells)
      if (cell.holds === joined) this.write(cell, isTrue ? whenTrue : whenFalse);
  }

  /** Marks the current path, so that a job can go on from it. */
  mark(): Mark {
    const mark = new Mark();
    this.write(mark, [true]);
    return mark;
  }

  /** Goes on once from where a path was marked. The other paths stay as they are. */
  resume(mark: Mark, code: () => void): void {
    const { holds } = mark;
    const goOn = () => {
      this.assume(mark, true);
      this.write(mark, [false]);
      code();
      return true;
    };
    const elsewhere = narrow(new Map([[mark, [false]]]), mark, holds, false);
    if (holds.length > 1) this.meet([goOn], [elsewhere]);
    else if (holds[0]) goOn();
  }

  /** Runs each path from the current state and joins the states of those that reach the end. */
  branch(paths: readonly Path[]): boolean {
    return paths.length === 1 ? paths[0]() : this.meet(paths);
  }

  /** Runs paths from the current state, and joins their ends with those of others that ran before. */
  private meet(paths: readonly Path[], others: readonly Snapshot[] = []): boolean {
    const start = this.log.length;
    const ends = [...others];
    this.forks++;
    for (const path of paths) {
      if (this.follow(path)) ends.push(this.changesSince(start));
      this.rewind(start);
    }
    this.forks--;
    this.join(ends);
    return ends.length > 0;
  }

  // Exceptions

  /** Runs a body, and then the handler in the states in which an exception arrived. */
  attempt(body: Path, handle: Path, risk?: Risk): boolean {
    const { length: start } = this.log;
    const attempt: Attempt = { start, arrivals: [], risk };
    this.attempts.push(attempt);
    this.exits.push(attempt.arrivals);
    const isReached = this.follow(body);
    this.exits.pop();
    this.attempts.pop();
    if (!attempt.arrivals.length) return isReached;
    const end = isReached ? this.changesSince(start) : undefined;
    this.rewind(start);
    const receive = () => {
      this.join(attempt.arrivals);
      return handle();
    };
    return end ? this.meet([receive], [end]) : receive();
  }

  private get attempted(): Attempt | undefined {
    return this.attempts[this.attempts.length - 1];
  }

  get risk(): Risk {
    return this.attempted?.risk;
  }

  /** Whether an operation that may throw matters, after what is known already. */
  get isWatching(): boolean {
    const { risk, notedAt } = this.attempted ?? {};
    return risk === "arrives" ? notedAt !== this.changes : !!risk && notedAt === undefined;
  }

  /** Notes that the current operation may throw. */
  noteRisk(): void {
    if (!this.isWatching || !this.attempted) return;
    const { risk } = this.attempted;
    if (typeof risk === "function") risk();
    else this.raise();
    this.attempted.notedAt = this.changes;
  }

  /** Throws an exception. The path ends. */
  raise(): false {
    const { attempted } = this;
    attempted?.arrivals.push(this.changesSince(attempted.start));
    return false;
  }

  // Loops and jumps

  /**
   * Runs paths that may each run any number of times, until another round adds nothing. A place that
   * gets several numbers can get any, and what still changes after some rounds becomes unknown.
   */
  repeat(paths: () => readonly Path[]): void {
    let round = paths();
    for (let count = 1; ; count++) {
      const before = this.log.length;
      this.branch([() => true, ...round]);
      for (const { cell } of this.log.slice(before))
        if (cell.holds.length > 1 && cell.holds.every(isNumeric)) this.write(cell, [unseen]);
      const next = paths();
      if (this.isAsAt(before) && next.length === round.length) return;
      if (count >= maxRounds) for (const { cell } of this.log.slice(before)) this.widen(cell);
      round = next;
    }
  }

  /**
   * Runs a body that can start itself again, until another round adds nothing. `again` stands for
   * such a start: the next round also begins in the state there, and the code after it goes on in
   * the states that the rounds so far ended in. Returns whether a round gets to the end.
   */
  recur(body: (again: () => void) => boolean): boolean {
    const start = this.log.length;
    let [starts, end]: [Snapshot, Snapshot] = [new Map(), new Map()];
    let isReached = false;
    for (let count = 1; ; count++) {
      let isStarted = false;
      const merge = (known: Snapshot, next: Snapshot): Snapshot => {
        this.rewind(start);
        this.meet([() => true], [known, next]);
        return this.changesSince(start);
      };
      const reached: Snapshot[] = [];
      this.meet([() => true], [starts]);
      const isEnding = this.follow(() =>
        body(() => {
          isStarted = true;
          reached.push(this.changesSince(start));
          this.meet([() => true], [end]);
        }),
      );
      isReached ||= isEnding;
      if (!isStarted) return isReached;
      const nextEnd = isEnding ? merge(end, this.changesSince(start)) : end;
      const nextStarts = reached.reduce(merge, starts);
      const isStable = isSameSnapshot(end, nextEnd) && isSameSnapshot(starts, nextStarts);
      this.rewind(start);
      if (isStable || count >= maxRounds) {
        for (const [cell, holds] of nextEnd) this.write(cell, holds);
        if (!isStable)
          for (const cell of [...nextEnd.keys(), ...nextStarts.keys()]) this.widen(cell);
        return isReached;
      }
      [starts, end] = [nextStarts, nextEnd];
    }
  }

  private widen(cell: Cell<unknown>): void {
    if (cell instanceof Mark) return;
    cell.isWide = true;
    const holds = this.summarize(cell, cell.holds);
    if (!isSameSet(holds, cell.holds)) this.write(cell, holds);
  }

  private summarize(cell: Cell<unknown>, holds: readonly unknown[]): readonly unknown[] {
    const summary = cell.summaryOf(holds);
    if (summary === undefined) for (const item of holds) this.lost.add(item);
    return [summary ?? unseen];
  }

  /** Marks the current state, so that the changes since then can be told. */
  get position(): number {
    return this.log.length;
  }

  changedSince(position: number): Iterable<Cell<unknown>> {
    return this.changesSince(position).keys();
  }

  /** Whether every cell holds what it held at a position, apart from some and the objects of those. */
  isAsAt(position: number, others: ReadonlySet<Cell<unknown>> = new Set()): boolean {
    this.spend(this.log.length - position);
    const seen = new Set<Cell<unknown>>();
    return this.log.slice(position).every(({ cell, before }) => {
      if (seen.has(cell) || others.has(cell) || (cell.owner && others.has(cell.owner))) return true;
      if (cell instanceof Mark) return true;
      seen.add(cell);
      return isSameSet(before, cell.holds);
    });
  }

  /** Runs a body that jumps can leave. `leave` keeps the state at the jump for the join at the end. */
  region(body: (leave: () => false) => boolean): boolean {
    const start = this.log.length;
    const exits: Snapshot[] = [];
    const { forks } = this;
    const depth = this.exits.push(exits);
    let isReached = false;
    const leave = () => {
      // Without a join on the way, the state stays as it is until the end.
      if (this.forks === forks && this.exits.length === depth) isReached = true;
      else exits.push(this.changesSince(start));
      return false as const;
    };
    if (this.follow(() => body(leave))) isReached = true;
    this.exits.pop();
    if (!exits.length) return isReached;
    if (isReached) exits.push(this.changesSince(start));
    this.rewind(start);
    this.join(exits);
    return true;
  }

  private changesSince(start: number): Snapshot {
    this.spend(this.log.length - start);
    const changes = new Map<Cell<unknown>, readonly unknown[]>();
    for (let i = start; i < this.log.length; i++)
      changes.set(this.log[i].cell, this.log[i].cell.holds);
    return changes;
  }

  private rewind(start: number): void {
    this.changes++;
    for (let i = this.log.length - 1; i >= start; i--) this.log[i].cell.holds = this.log[i].before;
    this.version = this.log[start]?.version ?? this.version;
    this.log.length = start;
  }

  private join(ends: readonly Snapshot[]): void {
    const joined = this.merge(ends);
    const splits = [...joined.keys()].flatMap((cell) => {
      const sides = cell instanceof Condition && sidesOf(cell, ends);
      if (!sides) return [];
      const merged = sides.map((side) => this.merge(side));
      const split = [...joined.keys()].flatMap((other) => {
        // Nothing reads the locations of an object where the object does not exist.
        if (other === cell || !merged.every((side) => isIn(side, other))) return [];
        const [left, right] = merged.map((side) => side.get(other) ?? other.holds);
        return isSameSet(left, right) ? [] : [[other, left, right] as const];
      });
      return [[cell, split] as const];
    });
    // One split can tell what another condition is on each side, so all of them get their lists first.
    for (const [cell, holds] of joined) {
      if (this.isUntouched(cell, holds, ends)) continue;
      if (holds.length > maxAlternatives) cell.isWide = true;
      const after = cell.isWide ? this.summarize(cell, holds) : holds;
      if (cell.isSplit) this.write(cell, [...after]);
      else if (!isSameSet(after, cell.holds)) this.write(cell, after);
    }
    for (const [condition, split] of splits) {
      const cells = new Map(condition.splits?.at === condition.holds ? condition.splits.cells : []);
      for (const [cell, { joined: before }] of cells) if (cell.holds !== before) cells.delete(cell);
      for (const [cell, ...sides] of split) {
        if (cell.isWide) continue;
        cell.isSplit = true;
        const [whenTrue, whenFalse] = sides.map((side) => [...side]);
        for (const side of [whenTrue, whenFalse]) this.narrowed.set(side, cell.holds);
        cells.set(cell, { joined: cell.holds, whenTrue, whenFalse });
      }
      condition.splits = { at: condition.holds, cells };
    }
  }

  /** Whether the paths only found out more about what a location held, and none of them wrote it. */
  private isUntouched(
    cell: Cell<unknown>,
    holds: readonly unknown[],
    ends: readonly Snapshot[],
  ): boolean {
    return (
      isSameSet(holds, cell.holds) &&
      ends.every((end) => {
        const held = end.get(cell) ?? cell.holds;
        return held === cell.holds || this.narrowed.get(held) === cell.holds;
      })
    );
  }

  /** What each changed cell holds after some of the paths that start from the current state. */
  private merge(ends: readonly Snapshot[]): Snapshot {
    const written = new Map<Cell<unknown>, (readonly unknown[])[]>();
    for (const end of ends)
      for (const [cell, holds] of end)
        if (isIn(end, cell)) entryOf(written, cell, (): (readonly unknown[])[] => []).push(holds);
    const merged = new Map<Cell<unknown>, readonly unknown[]>();
    for (const [cell, sets] of written) {
      const isKept = ends.some((end) => isIn(end, cell) && !end.has(cell));
      merged.set(cell, union(isKept ? [cell.holds, ...sets] : sets));
    }
    return merged;
  }
}

/** The ends of paths where a condition is true, and those where it is false, if some tell which. */
function sidesOf(condition: Condition, ends: readonly Snapshot[]) {
  const heldAt = (end: Snapshot) => end.get(condition) ?? condition.holds;
  const isTold = (held: readonly unknown[]) => held.length === 1 || held === condition.splits?.at;
  if (!ends.some((end) => isTold(heldAt(end)))) return;
  const sides = [true, false].map((isTrue) =>
    ends
      .filter((end) => heldAt(end).includes(isTrue))
      .map((end) => narrow(end, condition, heldAt(end), isTrue)),
  );
  return sides.every((side) => side.length) ? sides : undefined;
}

/** The end of paths that met before, for those of them where a condition was true, or false. */
function narrow(
  end: Snapshot,
  { splits }: Condition,
  held: readonly unknown[],
  isTrue: boolean,
): Snapshot {
  if (splits?.at !== held) return end;
  const narrowed = new Map(end);
  for (const [cell, { joined, whenTrue, whenFalse }] of splits.cells)
    if ((end.get(cell) ?? cell.holds) === joined) narrowed.set(cell, isTrue ? whenTrue : whenFalse);
  return narrowed;
}

/** Whether the object that has a location exists at the end of a path. */
function isIn(end: Snapshot, { owner }: Cell<unknown>): boolean {
  return !owner || (end.get(owner) ?? owner.holds).length > 0;
}

function isSameSnapshot(left: Snapshot, right: Snapshot): boolean {
  const [before, after] = [left, right].map((it) =>
    [...it].filter(([cell]) => !(cell instanceof Mark)),
  );
  return (
    before.length === after.length &&
    before.every(([cell, holds]) => isSameSet(holds, right.get(cell) ?? []))
  );
}

export function isSameSet(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((item) => right.includes(item));
}
