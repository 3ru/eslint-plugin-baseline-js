import { baselineYearLabel, getFeatureRecord, getKeyStatus } from "../baseline/resolve";
import type {
  CallGlobalDescriptor,
  CallMemberWithArgsDescriptor,
  Descriptor,
  NewWithOptionsDescriptor,
} from "../baseline/types";
import type { BaselineOption } from "../config";

export function baselineMessage(
  featureId: string,
  baseline: BaselineOption,
  subject?: string,
  compatKey?: string,
) {
  const feature = getFeatureRecord(featureId);
  const label = subject ?? `'${feature?.name ?? featureId}'`;
  const keyStatus = getKeyStatus(featureId, compatKey);
  const status = keyStatus ?? feature?.status;
  const target =
    baseline === "widely"
      ? "Widely available"
      : baseline === "newly"
        ? "Newly available"
        : baseline;
  let reason: string;

  if (status?.baseline === false) {
    reason = "It has Limited availability.";
  } else if (typeof baseline === "number") {
    reason = `Its Baseline year is ${baselineYearLabel(status) ?? "unknown"}.`;
  } else if (status?.baseline === "low") {
    reason = "It is Baseline Newly available.";
  } else if (status?.baseline === "high") {
    reason = "It is Baseline Widely available.";
  } else {
    reason = "Its Baseline status is unknown.";
  }

  const key = keyStatus ? `Compat key: ${compatKey}. ` : "";
  return `${label} does not meet your Baseline ${target} target. ${reason} ${key}Feature ID: ${featureId}.`;
}

export function delegateSubject(name: string): string {
  return `'${name}'`;
}

/** What a report is about. A key that can name several members gets no name. */
export function descriptorSubject(
  descriptor: Descriptor,
  isOneOfSeveral = false,
  calledWithoutNew = false,
): string {
  switch (descriptor.kind) {
    case "newIdent":
      if (descriptor.weakSymbol) return `A non-registered symbol in new ${descriptor.name}()`;
      return descriptor.withoutArguments ? `new ${descriptor.name}()` : `'${descriptor.name}'`;
    case "callGlobal":
      return descriptor.objectArg ? callSubject(descriptor) : `'${descriptor.name}'`;
    case "newMember":
    case "callStatic":
    case "staticMember":
      return `'${descriptor.base}.${descriptor.prop}'`;
    case "member":
      return isOneOfSeveral
        ? `A member of '${descriptor.base}'`
        : `'${descriptor.base}.${descriptor.prop}'`;
    case "instanceMember": {
      if (isOneOfSeveral) return `A member of ${descriptor.iface} instances`;
      const member = descriptor.prop.startsWith("@@")
        ? `[Symbol.${descriptor.prop.slice(2)}]`
        : descriptor.prop;
      return `The '${member}' member of ${descriptor.iface} instances`;
    }
    case "awaitedMember":
      return `The '${descriptor.prop}' property returned by ${descriptor.globals[0]}.${descriptor.method}()`;
    case "event":
      return `The '${descriptor.type}' event on ${descriptor.iface}`;
    case "callMemberWithArgs":
      if (descriptor.weakSymbolArgs)
        return `A non-registered symbol in ${descriptor.iface}.prototype.${descriptor.prop}()`;
      if (descriptor.promiseResult)
        return `The promise returned by ${descriptor.iface}.${descriptor.prop}()`;
      return callSubject(descriptor);
    case "newWithOptions":
      return `${calledWithoutNew ? "" : "new "}${callSubject(descriptor)}`;
  }
}

function callSubject(
  descriptor: CallGlobalDescriptor | CallMemberWithArgsDescriptor | NewWithOptionsDescriptor,
) {
  const args: string[] = [];
  const objectArg = descriptor.objectArg;

  if (descriptor.kind === "callMemberWithArgs" && descriptor.stringArg) {
    args[descriptor.stringArg.index] = descriptor.stringArg.values
      .map((value) => JSON.stringify(value))
      .join(" | ");
  }

  if (objectArg) {
    const properties = new Map<string, string>();

    if (objectArg.arrayIncludes) {
      const { key, value } = objectArg.arrayIncludes;
      properties.set(key, JSON.stringify([value]));
    }

    if (objectArg.clipboardType) {
      const key =
        objectArg.clipboardType === "web" ? "web <type>/<subtype>" : objectArg.clipboardType;
      properties.set(JSON.stringify(key), "...");
    }

    for (const key of [
      ...(objectArg.hasKeys ?? []),
      ...(objectArg.knownDefinedKeys ?? []),
      ...(objectArg.nameKeys ?? []),
    ]) {
      properties.set(key, "...");
    }

    for (const { key, values } of objectArg.keyValues ?? []) {
      properties.set(key, values?.map((value) => JSON.stringify(value)).join(" | ") || "...");
    }

    args[objectArg.index] =
      `{ ${Array.from(properties, ([key, value]) => `${key}: ${value}`).join(", ")} }`;
  }

  const argumentsText = Array.from(args, (argument) => argument ?? "...").join(", ");

  if ("name" in descriptor) return `${descriptor.name}(${argumentsText})`;

  const receiver = descriptor.viaCall
    ? `${descriptor.viaCall.prop}().`
    : descriptor.viaMember
      ? `${descriptor.viaMember.prop}.`
      : "";

  return `${receiver}${descriptor.prop}(${argumentsText})`;
}
