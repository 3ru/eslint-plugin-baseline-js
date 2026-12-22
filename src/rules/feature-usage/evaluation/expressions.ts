import type {
  AssignmentExpression,
  Expression,
  FunctionExpression,
  Node,
  ObjectExpression,
  UnaryExpression,
} from "estree";
import { isTypeSyntax, unwrap } from "../../../util/ast";
import type { Machine } from "./machine";
import { AbstractObject, type Thing, type Value } from "./objects";
import { union, unseen } from "./state";
import { isNode } from "./syntax";

/** Gives the value of each kind of expression. */
export class Expressions {
  constructor(private readonly machine: Machine) {}

  evaluate(node: Node): Value {
    if (!this.machine.enter(node)) return [this.machine.heap.typed(node)];
    const value = this.evaluateKind(node);
    this.machine.leave();
    return value;
  }

  private evaluateKind(node: Node): Value {
    const { bindings, calls, classes, frames, heap, jobs, members, model, state } = this.machine;
    switch (node.type) {
      case "Identifier":
        return bindings.read(node);
      case "Literal":
        return "regex" in node ? [heap.typed(node)] : [node.value as Thing];
      case "TemplateLiteral":
        for (const expression of node.expressions) this.evaluate(expression);
        return node.expressions.length ? [unseen] : [node.quasis[0].value.cooked ?? ""];
      case "ThisExpression":
        return frames.current.self;
      case "ArrayExpression": {
        const { values, open } = calls.evaluateArguments(node.elements);
        return [open ? heap.typed(node) : heap.makeArray(node, values)];
      }
      case "ObjectExpression":
        return [this.evaluateObject(node)];
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return [calls.makeFunction(node)];
      case "ClassExpression":
        return classes.evaluate(node);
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
        return this.choose(node.operator, this.evaluate(node.left), () =>
          this.evaluate(node.right),
        );
      case "ConditionalExpression": {
        const isTrue = this.test(node.test);
        const paths = [node.consequent, node.alternate];
        return isTrue === undefined
          ? model.collect(paths, (path) => this.evaluate(path))
          : this.evaluate(paths[isTrue ? 0 : 1]);
      }
      case "UnaryExpression":
        return this.evaluateUnary(node);
      case "BinaryExpression": {
        const left = this.evaluate(node.left as Expression);
        const right = this.evaluate(node.right);
        // A loop would compute another number in each round.
        const sum = state.certain ? add(node.operator, left, right) : undefined;
        return [sum ?? compute(node.operator, left, right)];
      }
      case "UpdateExpression":
        this.evaluate(node.argument);
        bindings.bind(node.argument, [unseen]);
        return [unseen];
      case "SequenceExpression":
        return node.expressions.map((expression) => this.evaluate(expression)).pop() ?? [];
      case "AwaitExpression": {
        const { current } = frames;
        const value = this.evaluate(node.argument);
        current.awaited = union([current.awaited ?? [], value]);
        const settled = jobs.settledValue(value);
        return settled.length && !settled.includes(unseen) ? settled : [heap.typed(node)];
      }
      default: {
        const inner = unwrap(node);
        if (inner !== node) return this.assertType(this.evaluate(inner), node);
        this.evaluateChildren(node);
        return [heap.typed(node)];
      }
    }
  }

  /** The truth value of an expression, if everything it can hold agrees. */
  test(node: Node): boolean | undefined {
    return unanimous(this.evaluate(node), truthOf);
  }

  private evaluateAssignment({ operator, left, right }: AssignmentExpression): Value {
    const { bindings } = this.machine;
    if (operator === "=") {
      const value = this.evaluate(right);
      bindings.bind(left, value);
      return value;
    }
    const current = this.evaluate(left);
    if (operator === "??=" || operator === "||=" || operator === "&&=")
      return this.choose(operator, current, () => {
        const value = this.evaluate(right);
        bindings.bind(left, value);
        return value;
      });
    this.evaluate(right);
    bindings.bind(left, [unseen]);
    return [unseen];
  }

  private evaluateUnary({ operator, argument }: UnaryExpression): Value {
    const { members, model } = this.machine;
    if (operator === "delete") {
      const member = unwrap(argument);
      if (member.type !== "MemberExpression" || member.object.type === "Super") return [unseen];
      const object = this.evaluate(member.object);
      const keys = members.keysOf(member);
      if (!keys.length) model.each(object, model.changeAny);
      else model.each(keys, (key) => model.each(object, (thing) => model.remove(thing, key)));
      return [unseen];
    }
    const isTrue = this.test(argument);
    if (operator === "void") return [undefined];
    return operator === "!" && isTrue !== undefined ? [!isTrue] : [unseen];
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
          model.each(keys, (key) => {
            model.define(object, key, {
              value,
              enumerable: true,
              writable: true,
              configurable: true,
            });
          });
      }
    }
    return object;
  }

  /** The left operand of a logical operator, the right one, or both if the left one does not tell. */
  private choose(operator: string, left: Value, right: () => Value): Value {
    const isKept = unanimous(left, (thing) => {
      const isTrue = truthOf(thing);
      if (operator.startsWith("??"))
        return thing === null || thing === undefined
          ? false
          : isTrue === undefined
            ? undefined
            : true;
      return operator.startsWith("&&") && isTrue !== undefined ? !isTrue : isTrue;
    });
    if (isKept !== undefined) return isKept ? left : right();
    return this.machine.model.collect([true, false], (isLeft) => (isLeft ? left : right()));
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

/** The truth value of one thing, unless only a type describes it. */
function truthOf(thing: Thing): boolean | undefined {
  if (thing === unseen) return undefined;
  if (!(thing instanceof AbstractObject)) return !!thing;
  return thing.origin.type && !thing.origin.invoke ? undefined : true;
}

/** The answer that everything an expression can hold agrees on. */
function unanimous(
  value: Value,
  answer: (thing: Thing) => boolean | undefined,
): boolean | undefined {
  const answers = new Set(value.map(answer));
  return answers.size === 1 ? [...answers][0] : undefined;
}

/** Whether two constants are equal. */
export function equality([left, ...others]: Value, [right, ...more]: Value): boolean | undefined {
  if (others.length || more.length || left === unseen || right === unseen) return;
  if (left instanceof AbstractObject || right instanceof AbstractObject) return;
  return left === right;
}

function add(operator: string, [left, ...a]: Value, [right, ...b]: Value): number | undefined {
  if (a.length || b.length || typeof left !== "number" || typeof right !== "number") return;
  if (operator === "+") return left + right;
  return operator === "-" ? left - right : undefined;
}

/** The result of an operator on constants. */
function compute(operator: string, left: Value, right: Value): Thing {
  const isEqual = equality(left, right);
  if (isEqual === undefined) return unseen;
  const [[a], [b]] = [left, right];
  if (operator === "===" || operator === "==") return isEqual;
  if (operator === "!==" || operator === "!=") return !isEqual;
  if (typeof a === "string" && typeof b === "string" && operator === "+") return a + b;
  if (typeof a !== "number" || typeof b !== "number") return unseen;
  if (operator === "<") return a < b;
  if (operator === "<=") return a <= b;
  if (operator === ">") return a > b;
  return operator === ">=" ? a >= b : unseen;
}
