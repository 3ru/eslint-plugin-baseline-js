import type {
  AssignmentExpression,
  Expression,
  FunctionExpression,
  LogicalExpression,
  Node,
  ObjectExpression,
  TemplateLiteral,
  UnaryExpression,
} from "estree";
import { isTypeSyntax, unwrap } from "../../../util/ast";
import type { Machine } from "./machine";
import { AbstractObject, plain, type Thing, type Value } from "./objects";
import { eachKey, isConstant, present } from "./operation";
import { applyBinary, applyUnary, truthOf, unanimous } from "./operators";
import { type Path, union, unseen } from "./state";
import { isChain, isNode } from "./syntax";

/** Gives the value of each kind of expression. */
export class Expressions {
  /** Goes to the end of the innermost optional chain. */
  private leaveChain?: Path;

  constructor(private readonly machine: Machine) {}

  evaluate(node: Node): Value {
    const { tasks } = this.machine;
    const known = tasks.known(node);
    if (known) return tasks.record(node, known);
    if (!this.machine.enter(node)) return [this.machine.heap.typed(node)];
    try {
      return tasks.record(node, this.evaluateKind(node));
    } finally {
      this.machine.leave();
    }
  }

  private evaluateKind(node: Node): Value {
    const { bindings, calls, classes, frames, heap, members, model } = this.machine;
    const { generators, protocols, tasks } = this.machine;
    switch (node.type) {
      case "Identifier":
        return bindings.read(node);
      case "Literal":
        return "regex" in node ? [heap.typed(node)] : [node.value as Thing];
      case "TemplateLiteral":
        return this.evaluateTemplate(node);
      case "ThisExpression":
        return frames.current.self;
      case "ArrayExpression": {
        const { values, open, rest = [unseen] } = calls.evaluateArguments(node.elements);
        return [heap.makeList(node, open ? [...values, rest] : values, !open)];
      }
      case "ObjectExpression":
        return [this.evaluateObject(node)];
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return [calls.makeFunction(node)];
      case "ClassExpression":
        return classes.evaluate(node);
      case "ChainExpression":
        return this.evaluateChain(node, () => this.evaluate(node.expression));
      case "MemberExpression":
        return members.evaluate(node).value;
      case "CallExpression":
        return calls.evaluate(node);
      case "TaggedTemplateExpression":
        return calls.evaluateTag(node);
      case "NewExpression":
        return classes.evaluateNew(node);
      case "AssignmentExpression":
        return this.evaluateAssignment(node);
      case "LogicalExpression":
        return this.choose(node, this.evaluate(node.left), () => this.evaluate(node.right));
      case "ConditionalExpression": {
        const isTrue = this.test(node.test);
        return model.collect(isTrue === undefined ? [true, false] : [isTrue], (isRun) => {
          this.assume(node.test, isRun);
          return this.evaluate(isRun ? node.consequent : node.alternate);
        });
      }
      case "UnaryExpression":
        return this.evaluateUnary(node);
      case "BinaryExpression": {
        const { left, operator, right } = node;
        return this.compute(
          operator,
          this.evaluate(left as Expression),
          this.evaluate(right),
          node,
        );
      }
      case "UpdateExpression": {
        const given = protocols.toPrimitive(this.evaluate(node.argument), "number", node);
        const before = applyUnary("+", given);
        const after = applyBinary(node.operator[0], before, [1]);
        bindings.bind(node.argument, after);
        return node.prefix ? after : before;
      }
      case "SequenceExpression":
        return node.expressions.map((expression) => this.evaluate(expression)).pop() ?? [];
      case "YieldExpression":
        return generators.yield(node);
      case "AwaitExpression":
        return tasks.wait(node, protocols.toPromise(this.evaluate(node.argument), node));
      default: {
        const inner = unwrap(node);
        if (inner !== node) return this.assertType(this.evaluate(inner), node);
        this.evaluateChildren(node);
        return [heap.typed(node)];
      }
    }
  }

  /** The result of an operator, after the methods that it calls to convert its operands. */
  private compute(operator: string, left: Value, right: Value, at: Node): Value {
    const { protocols, realm, state } = this.machine;
    if (/^[!=]==$/.test(operator)) return applyBinary(operator, left, right);
    if (/^in/.test(operator)) {
      if (!right.every(realm.isPresent)) state.noteRisk();
      if (operator === "instanceof") protocols.hasInstance(left, right, at);
      else protocols.hasProperty(left, right, at);
      return [unseen];
    }
    const isLoose = /^[!=]=$/.test(operator);
    const hint = isLoose || operator === "+" ? "default" : "number";
    const convert = (operand: Value, other: Value) =>
      isLoose && !other.some(mayConvert) ? operand : protocols.toPrimitive(operand, hint, at);
    return applyBinary(operator, convert(left, right), convert(right, left));
  }

  private evaluateTemplate({ expressions, quasis }: TemplateLiteral): Value {
    const { protocols } = this.machine;
    const values = expressions.map((expression) =>
      protocols.toPrimitive(this.evaluate(expression), "string", expression),
    );
    if (!values.every((value) => value.length === 1 && isConstant(value[0]))) return [unseen];
    const texts = [...values.map(([value]) => String(value)), ""];
    return [quasis.map(({ value: { cooked } }, index) => `${cooked}${texts[index]}`).join("")];
  }

  /** The truth value of an expression, if everything it can hold agrees. */
  test(node: Node): boolean | undefined {
    const { argument, operator } = unwrap(node) as UnaryExpression;
    if (operator !== "!") return this.truthOf(node, this.evaluate(node));
    const isTrue = this.test(argument);
    return isTrue === undefined ? undefined : !isTrue;
  }

  private truthOf(node: Node, value: Value): boolean | undefined {
    return unanimous(value, truthOf) ?? this.machine.bindings.truthOf(unwrap(node));
  }

  /** Runs the rest of the path for one truth value of an expression that was evaluated. */
  assume(test: Node, isTrue: boolean): void {
    const node = unwrap(test);
    if (node.type === "UnaryExpression" && node.operator === "!")
      this.assume(node.argument, !isTrue);
    else if (node.type === "LogicalExpression" && node.operator === (isTrue ? "&&" : "||")) {
      this.assume(node.left, isTrue);
      this.assume(node.right, isTrue);
    } else this.machine.bindings.assume(node, isTrue);
  }

  /** Evaluates something inside a node. If the node is an optional chain, `?.` can skip the rest. */
  evaluateChain(node: Node, action: () => Value): Value {
    const { state } = this.machine;
    if (!isChain(node)) return action();
    const { leaveChain } = this;
    const values: Value[] = [];
    const isReached = state.region((leave) => {
      this.leaveChain = () => {
        values.push([undefined]);
        return leave();
      };
      try {
        values.push(action());
      } finally {
        this.leaveChain = leaveChain;
      }
      return true;
    });
    return isReached ? union(values) : state.depart();
  }

  /** What a chain goes on with after a link. Behind `?.`, `null` and `undefined` end the chain. */
  passLink(link: Node, value: Value): Value {
    const { leaveChain } = this;
    if (!leaveChain || !("optional" in link && link.optional)) return value;
    const given = value.filter((thing) => thing !== null && thing !== undefined);
    const isKnown =
      given.length === value.length && given.every((thing) => truthOf(thing) !== undefined);
    if (isKnown) return value;
    const paths = given.length ? [leaveChain, () => true] : [leaveChain];
    return this.machine.state.branch(paths) ? given : this.machine.state.depart();
  }

  private evaluateAssignment(node: AssignmentExpression): Value {
    const { operator, left, right } = node;
    const { bindings } = this.machine;
    if (operator === "=") {
      const write = bindings.locate(left);
      const value = this.evaluate(right);
      write(value);
      return value;
    }
    const current = this.evaluate(left);
    if (operator === "??=" || operator === "||=" || operator === "&&=")
      return this.choose(node, current, () => {
        const value = this.evaluate(right);
        bindings.bind(left, value);
        return value;
      });
    const value = this.compute(operator.slice(0, -1), current, this.evaluate(right), left);
    bindings.bind(left, value);
    return value;
  }

  private evaluateUnary({ operator, argument }: UnaryExpression): Value {
    const { bindings, index, members, model, protocols } = this.machine;
    if (operator === "delete") {
      const member = unwrap(argument);
      if (member.type === "Identifier" && !index.variableOf(member))
        model.each(bindings.holdersOf(member), (thing) => model.remove(thing, member.name, member));
      if (member.type !== "MemberExpression" || member.object.type === "Super") return [unseen];
      this.evaluateChain(argument, () => {
        const object = present(this.passLink(member, this.evaluate(member.object)));
        const onFailure = this.machine.sourceCode.getScope(member).isStrict ? "throw" : "ignore";
        eachKey(
          this.machine,
          members.keysOf(member),
          (key) => model.each(object, (thing) => model.remove(thing, key, member, onFailure)),
          () => model.each(object, model.removeAny),
        );
        return [];
      });
      return [unseen];
    }
    const value = this.evaluate(argument);
    const isNumeric = /^[-+~]$/.test(operator);
    return applyUnary(
      operator,
      isNumeric ? protocols.toPrimitive(value, "number", argument) : value,
    );
  }

  private evaluateObject(node: ObjectExpression): AbstractObject {
    const { calls, classes, heap, members, model } = this.machine;
    const object = heap.make(node, {});
    for (const property of node.properties) {
      if (property.type === "SpreadElement") {
        model.copy(object, this.evaluate(property.argument), "define", property);
      } else if (property.kind !== "init" || property.method) {
        const method = calls.makeFunction(property.value as FunctionExpression, object);
        classes.defineMethod(object, property, method, true);
      } else {
        const keys = members.keysOf(property);
        const value = this.evaluate(property.value as Expression);
        const isPrototype = !property.computed && !property.shorthand && keys[0] === "__proto__";
        if (isPrototype) heap.setPrototype(object, value);
        else
          eachKey(
            this.machine,
            keys,
            (key) => model.write(object, key, value, plain),
            () => model.defineAny(object, { value, ...plain }),
          );
      }
    }
    return object;
  }

  /** The left operand of a logical operator, the right one, or both if the left one does not tell. */
  private choose(
    { left, operator }: LogicalExpression | AssignmentExpression,
    value: Value,
    right: () => Value,
  ): Value {
    const { model } = this.machine;
    if (operator.startsWith("??")) {
      const isMissing = unanimous(value, (thing) => {
        if (thing === null || thing === undefined) return true;
        return truthOf(thing) === undefined ? undefined : false;
      });
      if (isMissing !== undefined) return isMissing ? right() : value;
      return model.collect([true, false], (isKept) => (isKept ? value : right()));
    }
    const isTrue = this.truthOf(left, value);
    return model.collect(isTrue === undefined ? [true, false] : [isTrue], (isRun) => {
      this.assume(left, isRun);
      return isRun === operator.startsWith("&&") ? right() : value;
    });
  }

  /** Notes the type that the program gives to a value. */
  assertType(value: Value, node: Node): Value {
    for (const thing of value)
      if (thing instanceof AbstractObject)
        thing.assertedType ??= () => this.machine.types.typeAt(node);
    return value;
  }

  evaluateChildren(node: Node): void {
    for (const key of this.machine.sourceCode.visitorKeys[node.type] ?? []) {
      const child = (node as unknown as Record<string, unknown>)[key];
      for (const item of Array.isArray(child) ? child : [child])
        if (isNode(item) && !isTypeSyntax(item)) this.machine.statements.run(item);
    }
  }
}

/** Whether `==` converts an object to compare it with something. */
function mayConvert(other: Thing): boolean {
  if (other instanceof AbstractObject) return other.knownBy !== "place";
  return other !== null && other !== undefined;
}
