import { isOne } from "./identity";
import { maxAlternatives } from "./limits";
import { AbstractObject, type Thing, type Value } from "./objects";
import { isConstant } from "./operation";
import { union, unseen } from "./state";

type Constant = Exclude<Thing, AbstractObject | typeof unseen>;

/** The operators on two constants other than bigints, with which some of them throw. */
const arithmetic: Readonly<Partial<Record<string, (left: never, right: never) => Constant>>> = {
  "+": (left, right) => left + right,
  "-": (left, right) => left - right,
  "*": (left, right) => left * right,
  "/": (left, right) => left / right,
  "%": (left, right) => left % right,
  "<": (left, right) => left < right,
  "<=": (left, right) => left <= right,
  ">": (left, right) => left > right,
  ">=": (left, right) => left >= right,
};

function canCompute(thing: Thing): boolean {
  return isConstant(thing) && typeof thing !== "bigint";
}

/** Whether the file makes the object. Only a type describes the others, and it can be wrong. */
function isMade(thing: Thing): thing is AbstractObject {
  if (!(thing instanceof AbstractObject)) return false;
  const { knownBy, oneOf, origin } = thing;
  if (oneOf) return oneOf.holds.every(isMade);
  return knownBy === "place" || !origin.type || !!origin.invoke;
}

export function truthOf(thing: Thing): boolean | undefined {
  return isConstant(thing) ? !!thing : isMade(thing) || undefined;
}

/** `==` if it is loose, or else `===`. */
function areEqual(left: Thing, right: Thing, isLoose = false): boolean | undefined {
  if (isConstant(left) && isConstant(right)) return isLoose ? left == right : left === right;
  if (isMade(left) && isMade(right)) {
    if (left === right) return isOne(left) || undefined;
    return left.oneOf || right.oneOf ? undefined : false;
  }
  const other = isMade(left) ? right : isMade(right) ? left : unseen;
  const isDistinct = isConstant(other) && (!isLoose || other === null || other === undefined);
  return isDistinct ? false : undefined;
}

/** The answer that everything an expression can hold agrees on. */
export function unanimous(
  value: Value,
  answer: (thing: Thing) => boolean | undefined,
): boolean | undefined {
  const answers = new Set(value.map(answer));
  return answers.size === 1 ? [...answers][0] : undefined;
}

export function applyBinary(operator: string, left: Value, right: Value): Value {
  const results = union(left.map((a) => right.map((b): Thing => applyToThings(operator, a, b))));
  return results.length > maxAlternatives ? [unseen] : results;
}

function applyToThings(operator: string, left: Thing, right: Thing): Thing {
  if (/^[!=]=/.test(operator)) {
    const isEqual = areEqual(left, right, operator.length === 2);
    return isEqual === undefined ? unseen : isEqual === operator.startsWith("=");
  }
  const apply = arithmetic[operator];
  return apply && canCompute(left) && canCompute(right)
    ? apply(left as never, right as never)
    : unseen;
}

export function applyUnary(operator: string, operand: Value): Value {
  if (operator === "void") return [undefined];
  if (operator === "-") return applyBinary("*", operand, [-1]);
  if (operator === "+") return applyBinary("*", operand, [1]);
  return union(
    operand.map((thing): Value => {
      if (operator === "typeof") return [typeOf(thing)];
      const isTrue = truthOf(thing);
      return [operator === "!" && isTrue !== undefined ? !isTrue : unseen];
    }),
  );
}

function typeOf(thing: Thing): Thing {
  if (isConstant(thing)) return thing === null ? "object" : typeof thing;
  if (!isMade(thing)) return unseen;
  const { iface, invoke, type } = thing.origin;
  if (invoke) return "function";
  // A class of the file has a type as well.
  return type && !iface ? unseen : "object";
}
