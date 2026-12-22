import api from "./data/descriptors.api";
import jsbi from "./data/descriptors.jsbi";
import type { Descriptor } from "./types";

interface FeatureFilter {
  readonly only?: readonly string[];
  readonly ignore?: readonly string[];
}

type IncludeOption = boolean | FeatureFilter;

function matchesOnly(id: string, only?: readonly string[]): boolean {
  if (!only || only.length === 0) return true;
  return only.includes(id);
}

function matchesIgnore(id: string, ignore?: readonly string[]): boolean {
  return !!ignore && ignore.includes(id);
}

/** Whether the rule can match the descriptor only with type information. */
export function needsTypes(descriptor: Descriptor): boolean {
  if ("iface" in descriptor) return !descriptor.globals;
  return descriptor.kind === "newWithOptions" && !!descriptor.typedOnly;
}

export function getIncludedDescriptors(opts?: {
  webApis?: IncludeOption;
  jsBuiltins?: IncludeOption;
}): ReadonlyArray<Descriptor> {
  const out: Descriptor[] = [];
  const webApis = opts?.webApis ?? false;
  const jsBuiltins = opts?.jsBuiltins ?? false;

  if (webApis) {
    const conf = typeof webApis === "object" ? webApis : {};
    for (const d of api) {
      if (!matchesOnly(d.featureId, conf.only)) continue;
      if (matchesIgnore(d.featureId, conf.ignore)) continue;
      out.push(d);
    }
  }
  if (jsBuiltins) {
    const conf = typeof jsBuiltins === "object" ? jsBuiltins : {};
    for (const d of jsbi) {
      if (!matchesOnly(d.featureId, conf.only)) continue;
      if (matchesIgnore(d.featureId, conf.ignore)) continue;
      out.push(d);
    }
  }

  return out;
}
