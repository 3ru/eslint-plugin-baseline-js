/** What a location holds when no visible code decides it. */
export const unseen = Symbol("unseen");

/** A location and everything it may hold. Paths that meet leave the union of what each wrote. */
export class Cell<T> {
  /** Set once paths left too many alternatives. From then on every join gives `unseen`. */
  isWide = false;

  constructor(
    public holds: readonly T[],
    /** Holds something while the object that owns the location exists. */
    readonly owner?: Cell<true>,
  ) {}
}

/** Runs statements and returns whether control reaches the statement after them. */
export type Path = () => boolean;

type Snapshot = ReadonlyMap<Cell<unknown>, readonly unknown[]>;

const maxAlternatives = 8;

/** The sets are small, and most of them hold what the first one holds. */
export function union<T>([first = [], ...others]: readonly (readonly T[])[]): readonly T[] {
  let result = first;
  for (const set of others)
    for (const item of set) if (!result.includes(item)) result = [...result, item];
  return result;
}

/** Every cell of the program, with a log that lets several paths start from the same point. */
export class State {
  private log: { cell: Cell<unknown>; before: readonly unknown[] }[] = [];
  private forks = 0;

  constructor(private readonly spend: (steps: number) => void) {}

  /** Whether the current statement runs on every path that reaches this point. */
  get certain(): boolean {
    return this.forks === 0;
  }

  write<T>(cell: Cell<T>, holds: readonly T[]): void {
    this.log.push({ cell, before: cell.holds });
    cell.holds = holds;
  }

  /** Runs each path from the current state and joins the states of those that reach the end. */
  branch(paths: readonly Path[]): boolean {
    if (paths.length === 1) return paths[0]();
    const start = this.log.length;
    const ends: Snapshot[] = [];
    this.forks++;
    for (const path of paths) {
      if (path()) ends.push(this.changesSince(start));
      this.rewind(start);
    }
    this.forks--;
    this.join(ends);
    return ends.length > 0;
  }

  /** Runs paths that may each run any number of times, until another round adds nothing. */
  repeat(paths: () => readonly Path[]): void {
    let round = paths();
    for (;;) {
      const before = this.log.length;
      this.branch([() => true, ...round]);
      const next = paths();
      if (this.log.length === before && next.length === round.length) return;
      round = next;
    }
  }

  /** Runs a body that jumps can leave. `leave` keeps the state at the jump for the join at the end. */
  region(body: (leave: () => false) => boolean): boolean {
    const start = this.log.length;
    const { forks } = this;
    const exits: Snapshot[] = [];
    let reached = false;
    const leave = () => {
      if (this.forks === forks) reached = true;
      else exits.push(this.changesSince(start));
      return false as const;
    };
    if (body(leave)) reached = true;
    if (exits.length === 0) return reached;
    if (reached) exits.push(this.changesSince(start));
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
    for (let i = this.log.length - 1; i >= start; i--) this.log[i].cell.holds = this.log[i].before;
    this.log.length = start;
  }

  private join(ends: readonly Snapshot[]): void {
    const writers = new Map<Cell<unknown>, Snapshot[]>();
    for (const end of ends)
      for (const cell of end.keys()) {
        const known = writers.get(cell);
        if (known) known.push(end);
        else writers.set(cell, [end]);
      }
    for (const [cell, changed] of writers) {
      const { owner } = cell;
      const existsBefore = !owner || owner.holds.length > 0;
      const holders = existsBefore ? ends : (writers.get(owner) ?? []);
      const written = changed.map((end) => end.get(cell) ?? []);
      const holds = union(changed.length < holders.length ? [cell.holds, ...written] : written);
      cell.isWide ||= holds.length > maxAlternatives;
      const joined = cell.isWide ? [unseen] : holds;
      const isSame =
        joined.length === cell.holds.length && joined.every((item) => cell.holds.includes(item));
      if (!isSame) this.write(cell, joined);
    }
  }
}
