import type { Scope } from "eslint";
import type { Class, Node, Program } from "estree";
import { getGlobalPath, isTypeSyntax, unwrap } from "../../../util/ast";
import { entryOf, memoize } from "../memoize";
import { type Child, isTarget, type SourceIndex, wrapped } from "../source-index";
import { type Aliases, isIndex } from "./aliases";
import { readings } from "./builtins";
import type { Caller, Callers } from "./callers";
import { type Effects, effectsOf } from "./effects";
import { flows } from "./flows";
import type { Gaps } from "./gaps";
import { type Call, find, type Group, isBusy } from "./groups";
import type { Question } from "./inquiry";
import { maxBriefBody, maxGrowth, maxNesting, maxRegionSize } from "./limits";
import {
  constructorOf,
  enclosingFunction,
  type FunctionNode,
  isClass,
  isFunction,
  isJumpTarget,
  isStep,
  mayThrow,
  targetOf,
} from "./syntax";

/**
 * The nodes that an evaluation runs. What the region leaves out is unknown to the evaluation, never
 * absent: `isOpen` and `isConstant` say how much the part that runs can tell.
 */
export interface Region {
  /** The innermost function that has every statement of the region, or the file. */
  readonly root: FunctionNode | Program;
  /** The node that owns the statements of the file. */
  readonly programBody: Node;
  /** The names of the members that the statements read or write. */
  readonly names: ReadonlySet<string>;
  has(node: Node): boolean;
  /** The statements that the region runs out of the list that a node has. */
  statementsOf(owner: Node): readonly Node[];
  /** Whether a function touches the objects, so that its calls matter. */
  isInvolved(node: FunctionNode): boolean;
  readonly callers: Callers;
  /** What may happen in the statements that the region leaves out. */
  readonly gaps: Gaps;
  /** When code that is not visible can call a function. */
  callerOf(node: FunctionNode | Class): Caller;
  /** When code that is not visible can ask for a value of what a generator function makes. */
  callerOfGenerators(node: FunctionNode): Caller;
  /** What a part of the region does if it runs. */
  effectsOf(part: Node): Effects;
  /** Whether two runs of the root share no state. */
  readonly isClosed: boolean;
  /**
   * Whether code that the region does not run may write a variable, or a member of the objects that
   * a node gives. Without a key, whether it may write any of them.
   */
  isOpen(place: Scope.Variable | Node, key?: string): boolean;
  /** Whether another file can have an object that a node gives, once the file has run. */
  isPublished(node: Node): boolean;
  /** Whether an expression gives the same value whenever it runs. */
  isConstant(expression: Node): boolean;
  /** Whether an object that a node gives can also be one that only a declared type describes. */
  isShared(node: Node): boolean;
  /** Whether the region has every statement that touches the group, and every read of a member. */
  covers(group: Group, name?: string): boolean;
}

/** What ends or suspends the run of a function, by the word that starts it. */
const jumps = new Map<string, readonly Node["type"][]>([
  ["return", ["ReturnStatement"]],
  ["throw", ["ThrowStatement"]],
  ["await", ["AwaitExpression", "ForOfStatement"]],
  ["yield", ["YieldExpression"]],
]);

/**
 * Collects the statements that touch the objects of some groups, and those that decide whether they
 * run. Other statements stay out if they cannot change the answer, or if the region says that they
 * may.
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
  /** The groups whose members the region answers for. */
  private readonly starts: Group[] = [];
  private readonly touched = new Set<Child>();
  /** The functions and classes around the expressions that touch the objects. */
  private readonly involved = new Set<Node>();
  /** Short functions that run because the region calls them, although they touch no object. */
  private readonly helpers = new Set<Node>();
  private readonly called = new Map<Node, Caller>();
  private readonly advanced = new Map<Node, Caller>();
  /** The functions around all of these expressions, outermost first. */
  private path?: readonly Node[];
  /** Whether code that nothing here follows can call a function. */
  private readonly left = new Map<Node, boolean>();
  /** The variables that the region reads. */
  private readonly variables = new Set<Scope.Variable>();
  /** Expressions whose objects the region reads a member or an element of. */
  private readonly sources = new Set<Node>();

  constructor(
    private readonly aliases: Aliases,
    private readonly index: SourceIndex,
    readonly callers: Callers,
    readonly gaps: Gaps,
    /** The names of the members that a platform interface has. */
    private readonly members: ReadonlySet<string>,
    /** The member or the global name that the question is about. */
    private readonly question?: Pick<Question, "name" | "object">,
  ) {
    this.marked = new Set([index.sourceCode.ast]);
  }

  /** Returns nothing if more code touches the objects than an evaluation can follow. */
  build(start: readonly Group[], others: readonly Node[]): Region | undefined {
    this.addCopies(start);
    for (const node of others) this.touch(wrapped(node as Child));
    for (const { parent } of this.index.sitesOf("eval"))
      if (parent.type === "CallExpression") this.mark(parent, true);
    for (let round = 0; this.grow() || this.findCallers(); round++)
      if (this.isTooLarge() || round > maxGrowth) return;
    if (this.isTooLarge()) return;
    this.left.clear();
    for (const list of this.lists.values()) list.sort((a, b) => startOf(a) - startOf(b));
    return this;
  }

  // Answers

  get root(): FunctionNode | Program {
    const inner = this.path?.[this.path.length - 1] as FunctionNode | undefined;
    return inner ?? this.index.sourceCode.ast;
  }

  get programBody(): Node {
    const { scripts, sourceCode } = this.index;
    const { ast } = sourceCode;
    // A callback can also run from the template after initialization.
    if (!scripts || this.involved.size) return ast;
    if (scripts.length === 1) return scripts[0];
    // Never combine scripts or assume a relative execution order.
    const script = scripts.find((node) => this.marked.has(node));
    if (!script) return ast;
    for (const node of this.marked)
      if ((node as { parent?: Node }).parent === ast && node !== script) return ast;
    return script;
  }

  get isClosed(): boolean {
    const [start, end] = this.root.range ?? [0, 0];
    const isInside = ({ range: [from] = [0, 0] }: Node) => start <= from && from < end;
    return [...this.variables].every(
      (variable) =>
        variable.defs.every(({ name }) => isInside(name)) ||
        (!this.index.changesTo(variable).length && !this.aliases.at(variable).changes.size),
    );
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

  callerOf(node: FunctionNode | Class): Caller {
    return this.called.get(node) ?? "never";
  }

  callerOfGenerators(node: FunctionNode): Caller {
    return this.advanced.get(node) ?? "never";
  }

  readonly effectsOf = memoize((part: Node): Effects => {
    const { aliases, callers, index, involved, touched } = this;
    return effectsOf(part, { aliases, callers, index, involved, touched });
  });

  isOpen(place: Scope.Variable | Node, key?: string): boolean {
    if ("defs" in place) return this.index.changesTo(place).some((site) => !this.runs(site));
    // Only an assignment replaces the links between a function and its prototype.
    if (key === "prototype" || key === "constructor")
      return this.index.changesOf(key).some((site) => isTarget(site) && !this.runs(site));
    return this.mayDiffer(this.aliases.valueAt(place), key);
  }

  isPublished(node: Node): boolean {
    const seen = new Set<Group>();
    const isPublic = (start: Group): boolean => {
      const group = this.aliases.settle(start);
      if (seen.has(group)) return false;
      seen.add(group);
      // The evaluation itself follows the objects in question to where the module gives them away.
      return (group.isExported && !this.isStart(group)) || [...group.owners].some(isPublic);
    };
    return isPublic(this.aliases.valueAt(node));
  }

  /** Whether other code may change a member of the objects, or of those that they copy. */
  private mayDiffer(start: Group, key: string | undefined, seen = new Set<Group>()): boolean {
    const group = this.aliases.settle(start);
    if (seen.has(group)) return false;
    seen.add(group);
    const mayName = (name: string | null) =>
      key === undefined || name === null || name === key || isPosition(name);
    // Only the class that has a private member can change it.
    const isPrivate = key?.startsWith("#");
    return (
      (!isPrivate && this.isExposed(group)) ||
      [...find(group).changes].some(
        (site) => mayName(this.index.keyOf(site)) && !this.runs(site),
      ) ||
      [...find(group).sources].some((source) => this.mayDiffer(source, key, seen))
    );
  }

  readonly isConstant = memoize((expression: Node): boolean => {
    const node = unwrap(expression);
    switch (node.type) {
      case "Literal":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return true;
      case "ClassExpression":
        return !node.superClass || this.isConstant(node.superClass);
      case "TemplateLiteral":
        return node.expressions.every(this.isConstant);
      case "UnaryExpression":
        return node.operator !== "delete" && this.isConstant(node.argument);
      case "BinaryExpression":
      case "LogicalExpression":
        return this.isConstant(node.left) && this.isConstant(node.right);
      case "ConditionalExpression":
        return [node.test, node.consequent, node.alternate].every(this.isConstant);
      case "ArrayExpression":
        return node.elements.every((element) => element === null || this.isConstant(element));
      case "ObjectExpression":
        return node.properties.every(
          (property) =>
            property.type === "Property" &&
            (!property.computed || this.isConstant(property.key)) &&
            this.isConstant(property.value),
        );
      case "Identifier": {
        if (node.name === "undefined") return true;
        const variable = this.index.variableOf(node);
        if (variable) return this.isConstantVariable(variable);
        return !this.index.hasChange(node.name);
      }
      case "MemberExpression": {
        const key = this.index.keyOf(node);
        return key !== null && !this.index.hasChange(key) && this.isConstant(node.object);
      }
      default:
        return false;
    }
  });

  private isConstantVariable(variable: Scope.Variable): boolean {
    const [definition] = variable.defs;
    const { type, node, name } = definition;
    if (this.index.changesTo(variable).length) return false;
    if (type === "FunctionName" || type === "ClassName") return true;
    if (type !== "Variable" || node.id !== name || !node.init) return false;
    // Other code can read a `var` although the block that declares it does not run.
    const isHoisted = definition.parent.kind === "var" && isInBlock(definition.parent as Child);
    return !isHoisted && this.isConstant(node.init);
  }

  isShared(node: Node): boolean {
    return this.aliases.isShared(this.aliases.valueAt(node));
  }

  covers(group: Group, name?: string): boolean {
    const root = find(group);
    const isAsked = name === undefined || this.asksFor(root, name);
    return isAsked && this.isStart(root) && this.hasUses(root);
  }

  private hasUses(group: Group): boolean {
    return this.groups.get(find(group)) === sizeOf(group);
  }

  // What stays out

  /** Whether the region runs the code at a node. */
  private runs(node: Child): boolean {
    if (!this.isRun(enclosingFunction(node))) return false;
    let step = node;
    while (!isStep(step) && step.parent && !isFunction(step)) step = step.parent;
    return isFunction(step) || this.marked.has(step);
  }

  /**
   * Whether the region runs a function, or the file, each time that the program does. The evaluation
   * calls a function for the code that is not visible, if it is known to have the function.
   */
  private isRun(owner: Node | undefined): boolean {
    const around = owner ?? this.index.sourceCode.ast;
    if (around === this.root) return true;
    if (!this.involved.has(around) || this.path?.includes(around)) return false;
    return !this.isLeft(around) || this.callers.of(around as FunctionNode) !== "never";
  }

  /** Whether something that nothing here follows can call a function, also through another one. */
  private isLeft(node: Node): boolean {
    const known = this.left.get(node);
    if (known !== undefined) return known;
    this.left.set(node, false);
    const group = this.aliases.at(node);
    const isCalled = [...group.uses].some((use) => {
      const caller = enclosingFunction(use);
      return !!caller && caller !== this.root && this.isLeft(caller);
    });
    const isLeft = isCalled || this.aliases.isLeft(group);
    this.left.set(node, isLeft);
    return isLeft;
  }

  /** Whether code that the region does not run may have the objects, so that it can change them. */
  private isExposed(start: Group, seen = new Set<Group>()): boolean {
    const group = this.aliases.settle(start);
    if (seen.has(group)) return false;
    seen.add(group);
    if (group.isCrowded || group.isLeft) return true;
    if ([...group.handed].some((call) => !this.runs(call) && this.mayWrite(call as Call, group)))
      return true;
    return [...find(group).owners].some((owner) => this.isExposed(owner, seen));
  }

  /** Whether a call can write to an object that it gets, and nothing of the file shows how. */
  private mayWrite(call: Call, group: Group): boolean {
    const callee = unwrap(call.callee);
    const name = callee.type === "MemberExpression" ? this.index.keyOf(callee) : null;
    const operation = this.aliases.operationOf(call);
    // Another object of the group can have a method of the file under the name.
    if (operation !== undefined) return !readings.has(operation) && !this.isRead(call, group);
    if (name !== null && flows.get(name)?.writes) return true;
    return !this.aliases.isOwnMethod(call, group) && this.callers.ownerOf(call) === "unseen";
  }

  /** Whether a method only reads the collection that has it, and gives it to visible code alone. */
  private isRead({ arguments: given, callee }: Call, group: Group): boolean {
    const member = unwrap(callee);
    if (member.type !== "MemberExpression") return false;
    const flow = flows.get(this.index.keyOf(member) ?? "");
    if (!flow || flow.writes || this.aliases.valueAt(member.object) !== find(group)) return false;
    const isKnown = (it: Node) => isFunction(it) || this.callers.isPlatform(it);
    return !flow.passes || given.map(unwrap).every(isKnown);
  }

  // Marks

  private isTooLarge(): boolean {
    return this.size > maxRegionSize;
  }

  private mark(node: Child, isTouched: boolean): void {
    if (isTouched) this.involve(node);
    for (let child = node; !this.marked.has(child); child = child.parent) {
      this.marked.add(child);
      if (!isStep(child)) continue;
      this.size++;
      // Making an object of the class runs the initializer of a field, and the constructor.
      if (isTouched && child.type === "PropertyDefinition" && !child.static) {
        this.involved.add(child.parent.parent);
        const initializer = constructorOf(child.parent.parent as Class);
        if (initializer) this.involved.add(initializer);
      }
      entryOf(this.lists, child.parent, (): Node[] => []).push(child);
      this.unread.push(child);
    }
  }

  private involve(node: Child): void {
    const around = functionsAround(node);
    if (around.length > maxNesting) this.size = maxRegionSize + 1;
    const shared = this.path?.findIndex((owner, depth) => owner !== around[depth]) ?? -1;
    this.path = shared < 0 ? (this.path ?? around) : this.path?.slice(0, shared);
    for (const owner of around) this.involved.add(owner);
  }

  private grow(): boolean {
    const size = this.size + this.groups.size;
    this.left.clear();
    this.read();
    this.addCalls();
    this.addWrites();
    this.addChanges();
    this.addJumps();
    return this.unread.length > 0 || this.size + this.groups.size > size;
  }

  /** Notes what the marked statements read. */
  private read(): void {
    for (let step = this.unread.pop(); step && !this.isTooLarge(); step = this.unread.pop()) {
      const pending = this.partsOf(step);
      for (let node = pending.pop(); node; node = pending.pop()) {
        if (isStep(node) || isTypeSyntax(node)) continue;
        this.size++;
        this.readNode(node);
        if (isFunction(node)) this.addBrief(node);
        else pending.push(...this.childrenOf(node));
      }
      this.readJumps(step as Child);
      if (step.type === "VariableDeclarator" && step.init && step.id.type !== "Identifier")
        this.addSource(step.init);
      if (step.type === "ForOfStatement") this.addSource(step.right);
      if (isClass(step))
        for (const member of step.body.body)
          if ("value" in member && member.value) this.addBrief(member.value);
    }
  }

  private readNode(node: Node): void {
    if (node.type === "Identifier") this.readVariable(this.index.variableOf(node));
    else if (node.type === "CallExpression") {
      // An operation such as `Object.keys` reads its arguments.
      const isKnown = this.aliases.operationOf(node as Child & Call) !== undefined;
      for (const argument of isKnown ? node.arguments : []) this.addSource(argument);
    } else if (node.type === "SpreadElement") this.addSource(node.argument);
    else if (node.type === "ObjectPattern") for (const key of node.properties) this.readName(key);
    else if (node.type === "MemberExpression") {
      this.readName(node);
      this.addSource(node.object);
    }
  }

  private readName(node: Node): void {
    const name = this.index.keyOf(node);
    if (name !== null) this.names.add(name);
  }

  /** Notes an expression whose objects the file may make, so that their contents matter. */
  private addSource(expression: Node): void {
    let base = unwrap(expression);
    while (base.type === "MemberExpression") base = unwrap(base.object);
    const variable = base.type === "Identifier" ? this.index.variableOf(base) : undefined;
    const isImported = variable?.defs[0].type === "ImportBinding";
    if (base.type === "ThisExpression" || (variable && !isImported)) this.sources.add(expression);
  }

  private readVariable(variable: Scope.Variable | undefined): void {
    if (!variable) return;
    this.variables.add(variable);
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
      this.addBrief(node.body);
    } else if (node.body.body.length <= maxBriefBody) {
      this.helpers.add(node);
      for (const statement of node.body.body) this.mark(statement as Child, false);
    }
  }

  /** The code of a statement apart from the statements that it only lists. */
  private partsOf(step: Node): Node[] {
    if (step.type === "BlockStatement" || step.type === "StaticBlock") return [];
    if (step.type === "SwitchCase") return step.test ? [step.test] : [];
    return this.childrenOf(step);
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
      if (this.hasUses(root)) continue;
      this.groups.set(root, sizeOf(root));
      if (isBusy(root)) this.aliases.crowd(root);
      if (root.isCrowded) this.size = maxRegionSize + 1;
      else for (const use of this.usesOf(root)) this.touch(use);
      pending.push(...root.needs);
    }
  }

  /**
   * The uses that the region has to run. What happens to a member of an object matters only if a
   * question is about it. If the region reads another member, `isOpen` tells who may change it.
   */
  private usesOf(group: Group): readonly Child[] {
    const { question } = this;
    // The question about a global name is about the places that read it.
    const isName = question && !question.object && group === this.aliases.at(question.name);
    const uses = [...group.uses];
    if (isName || group.isOpen) return uses;
    const isAsked = this.isStart(group);
    return uses.filter((use) => {
      const { parent } = use;
      if (parent.type !== "MemberExpression" || parent.object !== use) return true;
      const name = this.index.keyOf(parent);
      if (name === null || name === "prototype" || isPosition(name)) return true;
      return (isAsked && this.asksFor(group, name)) || this.isSent(parent as Child, isAsked);
    });
  }

  /** Whether a member is called in a way that can do something to the object that has it. */
  private isSent(member: Child, isAsked: boolean): boolean {
    const callee = wrapped(member);
    const { parent: call } = callee;
    if (call.type === "TaggedTemplateExpression") return true;
    if (call.type !== "CallExpression" || call.callee !== callee) return false;
    if (!isAsked) return this.aliases.operationOf(call as Call) !== undefined;
    // A static method such as `Object.keys` leaves the object that has it as it is.
    const isStatic = !!getGlobalPath(callee, this.index.sourceCode);
    return !isStatic || this.callers.ownerOf(call as Call) === "unseen";
  }

  /** Whether the region answers for a member of its objects. */
  private asksFor({ isDerived }: Group, name: string): boolean {
    if (name === this.question?.name) return true;
    return this.members.has(name) && (isDerived || this.index.hasChange(name));
  }

  private isStart(group: Group): boolean {
    return this.starts.some((start) => find(start) === group);
  }

  private touch(use: Child): void {
    if (this.touched.has(use)) return;
    this.touched.add(use);
    this.mark(use, true);
  }

  /** Adds the objects that copy the members of the groups too, so that one region answers for all. */
  private addCopies(start: readonly Group[]): void {
    const pending = [...start];
    for (let next = pending.pop(); next && !this.isTooLarge(); next = pending.pop()) {
      if (this.covers(this.aliases.settle(next))) continue;
      this.starts.push(next);
      this.groups.delete(find(next));
      this.add(next);
      pending.push(...find(next).copies);
    }
  }

  /** The calls of a function decide whether it runs, and when. */
  private addCalls(): void {
    for (const node of this.involved)
      if (!this.path?.includes(node)) {
        const group = this.aliases.at(node);
        this.add(group);
        // Copying an object, or reading a member that is not named, runs its accessors.
        for (const owner of find(group).owners) {
          const holder = this.aliases.settle(owner);
          if (holder.copies.size || holder.isIndexed) this.add(holder);
        }
        if (isFunction(node) && node.generator) this.add(this.aliases.generatorsOf(node));
      }
    // A group can have joined one that the region has.
    for (const group of [...this.groups.keys()]) if (!this.hasUses(group)) this.add(group);
  }

  /** Finds out who can call the functions. Returns whether that joined groups of the region. */
  private findCallers(): boolean {
    for (const node of this.involved) {
      this.called.set(node, this.callers.of(node as FunctionNode | Class));
      if (isFunction(node) && node.generator)
        this.advanced.set(node, this.callers.ofGenerators(node));
    }
    return [...this.groups.keys()].some((group) => !this.hasUses(group));
  }

  /** The declaration and the other writes of a variable decide what the region reads from it. */
  private addWrites(): void {
    for (const variable of this.variables)
      if (!this.isConstantVariable(variable))
        for (const site of [...declarationsOf(variable), ...this.index.changesTo(variable)])
          this.addIfRun(site);
  }

  /** What changes the other objects that the region reads. */
  private addChanges(): void {
    const read = new Set([...this.sources].map((node) => this.aliases.valueAt(node)));
    const holders = new Set([...this.groups.keys(), ...read].map(find));
    for (const holder of holders)
      for (const owner of find(holder).owners) holders.add(this.aliases.settle(owner));
    for (const group of read) for (const site of find(group).changes) this.addIfRun(site);
    for (const holder of holders)
      for (const call of find(holder).handed)
        if (this.mayWrite(call as Call, find(holder))) this.addIfRun(call);
  }

  /**
   * What writes a location that the region reads runs too, if that takes no code around the root and
   * little more than the region has. Otherwise the location is open.
   */
  private addIfRun(site: Child): void {
    const owner = enclosingFunction(site);
    if (this.isRun(owner)) this.mark(site, false);
    else if (owner && this.size < maxRegionSize / 4 && this.isInside(owner)) this.mark(site, true);
  }

  private isInside(owner: Node): boolean {
    const around = functionsAround(owner as Child);
    return !!this.path?.every((node, depth) => node === around[depth]);
  }

  /** The jumps out of a statement of the region decide which of its parts run. */
  private readJumps(step: Child): void {
    for (const word of ["break", "continue"])
      for (const node of isJumpTarget(step) ? this.index.nodesWithin(step, word) : [])
        if (node.type === "BreakStatement" || node.type === "ContinueStatement")
          if (targetOf(node) === step) this.mark(node, false);
    if (step.type !== "TryStatement") return;
    const owner = enclosingFunction(step);
    for (const [word, types] of jumps)
      for (const node of this.index.nodesWithin(step, word))
        if (types.includes(node.type) && enclosingFunction(node) === owner) this.mark(node, false);
    this.readRisks(step.block);
  }

  /**
   * A statement of a `try` block runs if the evaluation can see whether it throws, so without a call
   * of code that nothing shows.
   */
  private readRisks(owner: Node): void {
    for (const node of this.childrenOf(owner)) {
      if (!isStep(node) || isFunction(node) || isClass(node) || !mayThrow(node)) continue;
      const parts = this.partsOf(node).filter((part) => !isStep(part));
      const calls = this.index
        .nodesWithin(node, "(")
        .filter(({ type }) => type === "CallExpression" || type === "NewExpression");
      const isKnown = calls.every((it) => this.aliases.operationOf(it as Child & Call));
      if (parts.some(mayThrow) && isKnown) this.mark(node as Child, false);
      this.readRisks(node);
    }
  }

  /** The jumps out of a function decide what else runs in it, and what runs before the rest. */
  private addJumps(): void {
    const { helpers, root } = this;
    const inner = [...this.involved].filter(
      (node) => node !== root && isFunction(node) && this.isRun(node),
    );
    // Nothing notices where a run of the root ends if it has every statement of the region.
    const isAlone = !inner.length && this.isClosed;
    for (const owner of new Set([root, ...inner, ...helpers])) {
      const isNoticed = owner !== root || !isAlone;
      for (const [word, types] of isNoticed ? jumps : [])
        for (const node of this.index.nodesOwnedBy(owner, word))
          if (types.includes(node.type)) this.mark(node, false);
      for (const { call, statement, isCertain } of this.index.throwsIn(owner))
        if ((isCertain && isNoticed && this.marked.has(owner)) || this.isGuarded(call))
          for (const node of [call, statement]) this.mark(node, false);
    }
  }

  /** Whether a `try` statement of the region handles what the call throws. */
  private isGuarded(call: Child): boolean {
    let child = call;
    for (let { parent } = call; parent && !isFunction(parent); child = parent, { parent } = parent)
      if (parent.type === "TryStatement" && parent.block === child) return this.marked.has(parent);
    return false;
  }
}

/** Whether a write under a name changes what an object has under other names or as elements. */
function isPosition(name: string): boolean {
  return isIndex(name) || name === "length" || name === "__proto__";
}

function startOf(node: Node): number {
  return node.range?.[0] ?? 0;
}

/** Whether a statement stands inside another one, and not in the body of a function or the file. */
function isInBlock({ parent }: Child): boolean {
  return parent.type !== "Program" && !(parent.parent && isFunction(parent.parent));
}

/** The functions around a node, outermost first. */
function functionsAround(node: Child): Node[] {
  const around: Node[] = [];
  for (let owner = enclosingFunction(node); owner; owner = enclosingFunction(owner))
    around.unshift(owner);
  return around;
}

function declarationsOf({ defs }: Scope.Variable): Child[] {
  return defs.flatMap(({ type, name }) => (type === "Variable" ? [name as Child] : []));
}

function sizeOf(group: Group): number {
  const { uses, needs } = find(group);
  return uses.size + needs.size;
}
