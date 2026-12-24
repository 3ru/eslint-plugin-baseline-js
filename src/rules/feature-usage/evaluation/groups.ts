import type { Scope } from "eslint";
import type { CallExpression, Class, NewExpression, Node } from "estree";
import type { Child } from "../source-index";
import { maxNames, maxUses } from "./limits";
import type { FunctionNode } from "./syntax";

/** A variable, a property name on any object, or a node that makes a value. */
type Place = Scope.Variable | string | Node;
export type Call = (CallExpression | NewExpression) & { readonly parent: Child };
/** What an array holds. For a function its result, its `this`, or one of its parameters. */
type Role = "element" | "result" | "self" | number;

/** A call of a method on an object that may not have the method of the file. */
export interface Send {
  readonly callee: Group;
  readonly object: Group;
  readonly name: string;
}

/** Expressions that may stand for the same object. */
export class Group {
  into?: Group;
  isWanted = false;
  /** Whether the group waits to be explored. */
  isQueued = false;
  /** Whether more code uses the objects than an evaluation can follow. */
  isCrowded = false;
  readonly parts = new Map<Role, Group>();
  /** How many of the uses only give the object another name, which adds little work. */
  aliases = 0;
  /** How many property names the group has. Each one brings every object with such a property. */
  names = 0;

  /** Places whose reads and writes are not in the group yet. */
  readonly unexplored: Place[] = [];
  /** The functions and classes, and the calls, whose values are not joined with their parts yet. */
  readonly unjoined: (FunctionNode | Class)[] = [];
  readonly unjoinedCalls: Call[] = [];

  /** Every expression that stands for the object. */
  readonly uses = new Set<Child>();
  /** The groups that decide what this one holds. */
  readonly needs = new Set<Group>();
  /** The groups that need this one. */
  readonly dependents = new Set<Group>();
  /** The groups of objects that copy the members of this one, and of those that it copies from. */
  readonly copies = new Set<Group>();
  readonly sources = new Set<Group>();
  /** The groups of objects that the file gives this one to, as a member or an element. */
  readonly owners = new Set<Group>();
  /** The groups of objects that it reads this one from. */
  readonly givers = new Set<Group>();
  readonly calls = new Set<Call>();
  /** Method calls that run a function of the group, or that one of its objects gets. */
  readonly sends = new Set<Send>();
  /** The built-in operations among the values, by the names that the specification gives them. */
  readonly operations = new Set<string>();
  readonly functions = new Set<FunctionNode>();
  /** The functions that have the objects as arguments. */
  readonly receivers = new Set<FunctionNode>();
  /** The groups of the functions that return the objects. */
  readonly returners = new Set<Group>();
  readonly classes = new Set<Class>();
  /** The names of the members that the file writes, deletes or defines on the object. */
  readonly changed = new Set<string>();
  /** The members that such a write or `delete` names. */
  readonly changes = new Set<Child>();
  /** The calls that get the object, unless they surely run a function of the file. */
  readonly handed = new Set<Child>();
  /** The keys of the members that it changes under a name that only a run can tell. */
  readonly keys = new Set<Group>();
  readonly strings = new Set<string>();
  /** The members and properties that a string of the group names. */
  readonly keyUses = new Set<Child>();
  /** The names of the members that an object of the group has because the file made it so. */
  readonly supplied = new Set<string>();

  /** Whether the file puts one of the strings together, so that only a run tells it. */
  isComputed = false;
  /** Whether the group has the keys or the values of its objects, as `Object.entries` gives them. */
  isListed = false;
  /** Whether the file makes one of the objects. If not, a declared type describes them. */
  isMade = false;
  /** Whether such an object takes its members from another one, by a copy or as its prototype. */
  isDerived = false;
  /** Whether a statement may change any member. */
  isOpen = false;
  /** Whether a built-in operation gets the values and may call them. */
  isPassed = false;
  /** Whether an object comes from a place that nothing here follows. */
  isForeign = false;
  /** Whether a list has one of the objects, so that a place in the list may name it. */
  isKept = false;
  /** Whether another file can import one of the objects. */
  isExported = false;
  /** Whether an object goes to a place that nothing here follows. */
  isLeft = false;
  /** Whether the file reads a member under a name that only a run can tell. */
  isIndexed = false;
}

type NamesOf<Fact> = Exclude<
  { [Name in keyof Group]: Group[Name] extends Fact ? Name : never }[keyof Group],
  undefined
>;

function listNames<Name extends string>(names: Readonly<Record<Name, true>>): readonly Name[] {
  return Object.keys(names) as Name[];
}

// What a group has as soon as one of its places has it. The types ask for every such field.
const sets = listNames<NamesOf<{ readonly size: number; add: unknown }>>({
  ...{ uses: true, needs: true, dependents: true, copies: true, sources: true },
  ...{ owners: true, givers: true, calls: true, sends: true, operations: true },
  ...{ functions: true, receivers: true, returners: true, classes: true },
  ...{ changed: true, changes: true },
  ...{ handed: true, keys: true, strings: true, keyUses: true, supplied: true },
});
const lists = listNames<NamesOf<readonly unknown[]>>({
  ...{ unexplored: true, unjoined: true, unjoinedCalls: true },
});
const flags = listNames<NamesOf<boolean>>({
  ...{ isWanted: true, isQueued: true, isCrowded: true, isListed: true, isMade: true },
  ...{ isDerived: true, isOpen: true, isPassed: true, isForeign: true, isKept: true },
  ...{ isExported: true, isLeft: true, isIndexed: true, isComputed: true },
});
const counts = listNames<NamesOf<number>>({ aliases: true, names: true });

/**
 * Owns the groups and the order in which they are explored. Two groups that turn out to share an
 * object become one, and a group is explored only if a question depends on it.
 */
export abstract class Groups {
  private readonly groups = new Map<Place, Group>();
  private readonly merges: [Group, Group][] = [];
  private readonly queue: Group[] = [];
  /** Whether an error left the groups unfinished, so that they say nothing about the file. */
  private isBroken = false;

  /** Adds what the places of a group do with its objects. */
  protected abstract explore(group: Group): void;

  /** The group of a variable, a property name, or a node that makes a value. */
  at(place: Place): Group {
    return this.settle(this.groupOf(place));
  }

  /** Notes that more code uses the objects than can be followed, here and in what depends on them. */
  crowd(group: Group): void {
    const pending = [group];
    for (let next = pending.pop(); next; next = pending.pop()) {
      const root = find(next);
      if (root.isCrowded) continue;
      root.isCrowded = true;
      pending.push(...root.dependents);
    }
  }

  settle(group: Group): Group {
    if (this.isBroken) this.crowd(group);
    const known = find(group);
    if (known.isCrowded || (known.isWanted && !this.queue.length)) return known;
    this.want(group);
    this.finish(() => {
      while (!find(group).isCrowded) {
        const next = this.queue.pop();
        if (!next) break;
        const root = find(next);
        root.isQueued = false;
        this.explore(root);
      }
    });
    return find(group);
  }

  merge(left: Group, right: Group): void {
    if (find(left) === find(right)) return;
    this.merges.push([left, right]);
    if (this.merges.length > 1) return;
    this.finish(() => {
      for (let [pair] = this.merges; pair; [pair] = this.merges) {
        this.unite(find(pair[0]), find(pair[1]));
        this.merges.shift();
      }
    });
  }

  private finish(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.isBroken = true;
      throw error;
    }
  }

  private unite(left: Group, right: Group): void {
    if (left === right) return;
    const [target, source] = left.uses.size < right.uses.size ? [right, left] : [left, right];
    if (left.isCrowded || right.isCrowded) for (const group of [left, right]) this.crowd(group);
    const unwanted = target.isWanted ? source : target;
    const isNewlyWanted = left.isWanted !== right.isWanted;
    const needs = isNewlyWanted ? [...unwanted.needs] : [];
    source.into = target;
    for (const name of sets) if (source[name].size) addAll<unknown>(target[name], source[name]);
    for (const name of lists)
      if (source[name].length) (target[name] as unknown[]).push(...source[name]);
    for (const name of flags) if (source[name]) target[name] = true;
    for (const name of counts) target[name] += source[name];
    if (target.names > maxNames) this.crowd(target);
    for (const [role, part] of source.parts) {
      const other = target.parts.get(role);
      if (other) this.merges.push([other, part]);
      else target.parts.set(role, part);
    }
    if (target.isWanted) this.enqueue(target);
    for (const need of needs) this.want(need);
  }

  /** Explores a group and those that it needs, now and when they get another place. */
  private want(group: Group): void {
    const pending = [group];
    for (let next = pending.pop(); next; next = pending.pop()) {
      const root = find(next);
      if (root.isWanted) continue;
      root.isWanted = true;
      this.enqueue(root);
      pending.push(...root.needs);
    }
  }

  private enqueue(root: Group): void {
    if (root.isQueued) return;
    root.isQueued = true;
    this.queue.push(root);
  }

  /** Looks at a group again after code outside its own places changed it. */
  protected revisit(group: Group): void {
    const root = find(group);
    if (root.isWanted) this.enqueue(root);
  }

  /** Makes one group depend on another, which is explored with it. */
  protected need(group: Group, other: Group): void {
    const root = find(group);
    root.needs.add(other);
    find(other).dependents.add(root);
    if (find(other).isCrowded) this.crowd(root);
    if (root.isWanted) this.want(other);
  }

  protected groupOf(place: Place): Group {
    const known = this.groups.get(place);
    if (known) return find(known);
    const group = new Group();
    group.unexplored.push(place);
    if (typeof place === "string") group.names = 1;
    this.groups.set(place, group);
    return group;
  }

  protected partOf(callee: Group, role: Role): Group {
    const root = find(callee);
    const known = root.parts.get(role);
    if (known) return find(known);
    const part = new Group();
    part.needs.add(root);
    part.isCrowded = root.isCrowded;
    if (role === "result") part.returners.add(root);
    if (role === "element") {
      for (const link of [part.owners, part.givers]) link.add(root);
      part.isKept = true;
    }
    root.dependents.add(part);
    root.parts.set(role, part);
    return part;
  }
}

/** Whether more code uses the objects than an evaluation can follow. */
export function isBusy({ aliases, uses }: Group): boolean {
  return uses.size - aliases > maxUses;
}

export function find(group: Group): Group {
  let root = group;
  while (root.into) root = root.into;
  for (let next = group; next !== root; ) {
    const { into = root } = next;
    next.into = root;
    next = into;
  }
  return root;
}

export function addAll<Item>(target: Set<Item>, items: Iterable<Item>): void {
  for (const item of items) target.add(item);
}
