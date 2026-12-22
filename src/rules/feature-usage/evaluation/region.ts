import type { Scope } from "eslint";
import type { Node, Program } from "estree";
import { isTypeSyntax } from "../../../util/ast";
import { entryOf } from "../memoize";
import { type Child, isTarget, type SourceIndex, wrapped } from "../source-index";
import type { Aliases } from "./aliases";
import { find, type Group, isBusy } from "./groups";
import { maxBriefBody, maxGrowth, maxNesting, maxRegionSize } from "./limits";
import { enclosingFunction, type FunctionNode, isClass, isFunction } from "./syntax";

/** The nodes that a region runs. It keeps every other statement of the file out of an evaluation. */
export interface Region {
  /** The innermost function that has every statement of the region, or the file. */
  readonly root: FunctionNode | Program;
  /** The names of the members that the statements read or write. */
  readonly names: ReadonlySet<string>;
  has(node: Node): boolean;
  /** The statements that the region runs out of the list that a node has. */
  statementsOf(owner: Node): readonly Node[];
  /** Whether a function touches the objects, so that its calls matter. */
  isInvolved(node: FunctionNode): boolean;
  /** Whether running the code may write to the objects. */
  mayChange(node: Node): boolean;
  /** Whether no statement around the root is a part, so that two runs of it share no state. */
  readonly isClosed: boolean;
  /** Whether code outside the region may write the variable, or a member with the name. */
  isOpen(place: Scope.Variable | string): boolean;
  /** Whether the region has every statement that touches the group. */
  covers(group: Group): boolean;
}

const jumps = ["return", "throw", "break", "continue", "await", "yield"];

/**
 * Collects the statements that touch the objects of some groups, and those that decide whether they
 * run. Statements on other objects cannot change the answer, so they stay out.
 */
export class RegionBuilder implements Region {
  /** How many nodes the region has. */
  private size = 0;
  readonly names = new Set<string>();
  /** Every node that runs, and what is around it. */
  private readonly marked: Set<Node>;
  /** The marked statements of each block, class or file. */
  private readonly lists = new Map<Node, Node[]>();
  private readonly unread: Node[] = [];
  /** The groups of the region, each with its size when its uses were marked. */
  readonly groups = new Map<Group, number>();
  private readonly touched = new Set<Child>();
  /** The functions and classes around the expressions that touch the objects. */
  private readonly involved = new Set<Node>();
  /** Those of the functions that may write to the objects. */
  private readonly changing = new Set<Node>();
  /** The functions around all of these expressions, outermost first. */
  private path?: readonly Node[];
  /** Variables that a statement of the file writes again. */
  private readonly variables = new Set<Scope.Variable>();
  private readonly open = new Set<Scope.Variable | string>();

  constructor(
    private readonly aliases: Aliases,
    private readonly index: SourceIndex,
    /** The nodes of earlier regions, and how many of them the region can have again. */
    private readonly known: Set<Node>,
    public repeats: number,
  ) {
    this.marked = new Set([index.sourceCode.ast]);
  }

  /** Returns nothing if more code touches the objects than an evaluation can follow. */
  build(start: readonly Group[]): Region | undefined {
    this.addCopies(start);
    for (const { parent } of this.index.sitesOf("eval"))
      if (parent.type === "CallExpression") this.mark(parent, true);
    for (let round = 0; this.grow(); round++) if (this.isTooLarge() || round > maxGrowth) return;
    if (this.isTooLarge()) return;
    this.spreadChanges();
    this.findOpenNames();
    for (const node of this.marked) this.known.add(node);
    for (const list of this.lists.values()) list.sort((a, b) => startOf(a) - startOf(b));
    return this;
  }

  // Answers

  get root(): FunctionNode | Program {
    const inner = this.path?.[this.path.length - 1] as FunctionNode | undefined;
    return inner ?? this.index.sourceCode.ast;
  }

  get isClosed(): boolean {
    const [start, end] = this.root.range ?? [0, 0];
    return [...this.lists.values()]
      .flat()
      .every(({ range: [from, to] = [0, 0] }) => (from < start ? to >= end : to <= end));
  }

  has(node: Node): boolean {
    return this.marked.has(node);
  }

  statementsOf(owner: Node): readonly Node[] {
    return this.lists.get(owner) ?? [];
  }

  isInvolved(node: FunctionNode): boolean {
    return this.involved.has(node);
  }

  mayChange(node: Node): boolean {
    return !isFunction(node) || this.changing.has(node);
  }

  isOpen(place: Scope.Variable | string): boolean {
    return this.open.has(place);
  }

  covers(group: Group): boolean {
    return this.groups.get(find(group)) === sizeOf(group);
  }

  // Marks

  private isTooLarge(): boolean {
    return this.size > maxRegionSize || this.repeats < 0;
  }

  private mark(node: Child, isTouched: boolean): void {
    if (isTouched) this.involve(node);
    for (let child = node; !this.marked.has(child); child = child.parent) {
      this.marked.add(child);
      if (this.known.has(child)) this.repeats--;
      if (!isStep(child)) continue;
      this.size++;
      // Making an object of the class runs the initializer of a field.
      if (isTouched && child.type === "PropertyDefinition" && !child.static)
        this.involved.add(child.parent.parent);
      entryOf(this.lists, child.parent, (): Node[] => []).push(child);
      this.unread.push(child);
    }
  }

  private involve(node: Child): void {
    const around = functionsAround(node);
    if (around.length > maxNesting) this.repeats = -1;
    const shared = this.path?.findIndex((owner, depth) => owner !== around[depth]) ?? -1;
    this.path = shared < 0 ? (this.path ?? around) : this.path?.slice(0, shared);
    for (const owner of around) this.involved.add(owner);
  }

  private grow(): boolean {
    const size = this.size + this.groups.size;
    this.read();
    this.addCalls();
    this.addWrites();
    this.addJumps();
    return this.unread.length > 0 || this.size + this.groups.size > size;
  }

  /** Notes what the marked statements read. */
  private read(): void {
    for (let step = this.unread.pop(); step && !this.isTooLarge(); step = this.unread.pop()) {
      const pending = this.childrenOf(step);
      for (let node = pending.pop(); node; node = pending.pop()) {
        if (isStep(node) || isTypeSyntax(node)) continue;
        this.size++;
        if (node.type === "Identifier") this.readVariable(this.index.variableOf(node));
        const name = node.type === "MemberExpression" ? this.index.keyOf(node) : null;
        if (name !== null) this.names.add(name);
        if (isFunction(node)) this.addBrief(node);
        else pending.push(...this.childrenOf(node));
      }
      if (isClass(step))
        for (const member of step.body.body)
          if ("value" in member && member.value) this.addBrief(member.value);
    }
  }

  private readVariable(variable: Scope.Variable | undefined): void {
    if (!variable) return;
    if (this.index.changesTo(variable).length) this.variables.add(variable);
    for (const { type, node } of variable.defs)
      if (type === "FunctionName") this.addBrief(node);
      else if (type === "Variable" && node.init) this.addBrief(node.init);
  }

  /** A short function runs if the region calls it, although it touches none of the objects. */
  private addBrief(node: Node): void {
    if (!isFunction(node) || !node.body || this.marked.has(node.body)) return;
    if (node.body.type !== "BlockStatement") {
      this.marked.add(node.body);
      this.unread.push(node.body);
    } else if (node.body.body.length <= maxBriefBody)
      for (const statement of node.body.body) this.mark(statement as Child, false);
  }

  private childrenOf(node: Node): Node[] {
    return (this.index.sourceCode.visitorKeys[node.type] ?? []).flatMap((key) => {
      const child = (node as unknown as Record<string, Node | (Node | null)[] | null>)[key];
      return Array.isArray(child) ? child.filter((item) => item !== null) : (child ?? []);
    });
  }

  // Groups

  private add(group: Group): void {
    const pending = [group];
    for (let next = pending.pop(); next && !this.isTooLarge(); next = pending.pop()) {
      const root = this.aliases.settle(next);
      if (this.covers(root)) continue;
      this.groups.set(root, sizeOf(root));
      if (isBusy(root)) this.aliases.crowd(root);
      if (root.isCrowded) this.size = maxRegionSize + 1;
      else for (const use of root.uses) this.touch(use);
      pending.push(...root.needs);
    }
  }

  private touch(use: Child): void {
    if (this.touched.has(use)) return;
    this.touched.add(use);
    this.mark(use, true);
    if (isChange(use)) for (const owner of functionsAround(use)) this.changing.add(owner);
  }

  /** Adds the objects that copy the members of the groups too, so that one region answers for all. */
  private addCopies(start: readonly Group[]): void {
    const pending = [...start];
    for (let next = pending.pop(); next && !this.isTooLarge(); next = pending.pop()) {
      if (this.covers(this.aliases.settle(next))) continue;
      this.add(next);
      pending.push(...find(next).copies);
    }
  }

  /** The calls of a function decide whether it runs, and when. */
  private addCalls(): void {
    for (const node of this.involved)
      if (!this.path?.includes(node)) this.add(this.aliases.at(node));
    // A group can have joined one that the region has.
    for (const group of [...this.groups.keys()]) if (!this.covers(group)) this.add(group);
  }

  /** The other writes of a variable decide what the region reads from it. */
  private addWrites(): void {
    for (const variable of this.variables)
      for (const identifier of [...initializersOf(variable), ...this.index.changesTo(variable)]) {
        const owner = enclosingFunction(identifier);
        if (!owner || this.marked.has(owner)) this.mark(identifier, false);
        else this.open.add(variable);
      }
  }

  private addJumps(): void {
    const depth = this.path?.length ? this.path.length - 1 : 0;
    const outer = this.path?.slice(0, depth) ?? [];
    const owners = [...this.involved].filter((node) => isFunction(node) && !outer.includes(node));
    if (!this.path?.length) owners.push(this.index.sourceCode.ast);
    for (const owner of owners)
      for (const text of jumps)
        for (const node of this.index.nodesOwnedBy(owner, text))
          if (isJump(node) && this.marked.has(targetOf(node))) this.mark(node, false);
  }

  /** A function that calls one which changes the objects changes them too. */
  private spreadChanges(): void {
    const pending = [...this.changing];
    for (let node = pending.pop(); node; node = pending.pop()) {
      if (this.path?.includes(node)) continue;
      for (const use of this.aliases.at(node).uses)
        for (const owner of functionsAround(use))
          if (!this.changing.has(owner)) {
            this.changing.add(owner);
            pending.push(owner);
          }
    }
  }

  private findOpenNames(): void {
    const own = new Set<string | null>();
    for (const { parent } of this.touched)
      if (parent.type === "MemberExpression") own.add(this.index.keyOf(parent));
    for (const name of this.names)
      if (!own.has(name) && this.index.changesOf(name).some((site) => this.isLeftOut(site)))
        this.open.add(name);
  }

  private isLeftOut(site: Child): boolean {
    if (site.type !== "MemberExpression" || !isTarget(site)) return false;
    let step: Child = site;
    while (step.parent && !isStep(step)) step = step.parent;
    return !this.marked.has(step);
  }
}

function startOf(node: Node): number {
  return node.range?.[0] ?? 0;
}

/** The functions around a node, outermost first. */
function functionsAround(node: Child): Node[] {
  const around: Node[] = [];
  for (let owner = enclosingFunction(node); owner; owner = enclosingFunction(owner))
    around.unshift(owner);
  return around;
}

function initializersOf({ references }: Scope.Variable): Child[] {
  return references.flatMap(({ identifier, init }) => (init ? [identifier as Child] : []));
}

function sizeOf(group: Group): number {
  const { uses, needs } = find(group);
  return uses.size + needs.size;
}

/** Whether a use of an object is more than a read of one of its members. */
function isChange(use: Child): boolean {
  const { parent } = use;
  if (parent.type !== "MemberExpression" || parent.object !== use) return !isFunction(use);
  const member = wrapped(parent as Child);
  return isTarget(member) || member.parent.type === "UnaryExpression";
}

/** Whether a node runs on its own: a statement, a declaration or a member of a class. */
function isStep({ type }: Node): boolean {
  return /(?:Statement|Declaration|Declarator|Definition|Block|SwitchCase|CatchClause)$/.test(type);
}

function isJump({ type }: Node): boolean {
  return /^(?:Return|Throw|Break|Continue)Statement$|^(?:Await|Yield)Expression$/.test(type);
}

/** What a jump leaves: the loop or the switch of a `break` without a label, or else the function. */
function targetOf(jump: Child): Node {
  const isNear = /^(?:Break|Continue)/.test(jump.type) && !("label" in jump && jump.label);
  const left =
    jump.type === "BreakStatement" ? /^(?:For|While|DoWhile|Switch)/ : /^(?:For|While|DoWhile)/;
  let target = jump.parent;
  while (target.parent && !(isNear ? left.test(target.type) : isFunction(target)))
    target = target.parent;
  return target;
}
