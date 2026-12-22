#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { features } from "web-features";
import mapping from "../../src/baseline/mapping/syntax.ts";
import { REPORTED_AS, UNDETECTED_KEYS } from "./javascript-keys.mjs";

/** @typedef {{ baseline?: unknown, baseline_low_date?: string }} Status */
/** @typedef {{ compatKey?: string }} Detection */
/**
 * @typedef {{
 *   kind: string,
 *   compat_features?: string[],
 *   status?: Status & { by_compat_key?: Record<string, Status> },
 * }} Feature
 */

/**
 * The date a key became Baseline. A key without one is newer than every target.
 * @param {Status} [status]
 */
function baselineDate(status) {
  const date = status?.baseline ? status.baseline_low_date : undefined;
  return date?.replace("≤", "") ?? "9999";
}

/**
 * Finds what reports each `javascript.*` key that some Baseline target excludes. Every target
 * includes the keys of the first Baseline year, so no diagnostic can depend on those.
 *
 * @param {Readonly<Record<string, Feature>>} source
 * @param {Readonly<Record<string, readonly Detection[]>>} delegates by feature ID
 * @param {readonly Detection[]} descriptors
 */
export function accountForJavaScriptKeys(source, delegates, descriptors) {
  /** @type {Map<string, { featureId: string, date: string }>} */
  const keys = new Map();
  for (const [featureId, { kind, compat_features = [], status }] of Object.entries(source)) {
    if (kind !== "feature") continue;
    for (const key of compat_features) {
      if (!key.startsWith("javascript.")) continue;
      keys.set(key, { featureId, date: baselineDate(status?.by_compat_key?.[key] ?? status) });
    }
  }
  const exact = new Set(
    [...descriptors, ...Object.values(delegates).flat()].map(({ compatKey }) => compatKey),
  );
  /** @param {string} key */
  const dateOf = (key) => keys.get(key)?.date ?? "";

  /** @param {string} key @returns {string | undefined} the key or feature that is reported */
  function detection(key) {
    if (exact.has(key)) return key;
    const { featureId, date } = keys.get(key) ?? { featureId: "", date: "" };
    const wholeFeature = delegates[featureId]?.some(({ compatKey }) => !compatKey);
    if (wholeFeature && date <= baselineDate(source[featureId].status)) return featureId;

    const path = key.split(".");
    const parents = path.map((_, index) => path.slice(0, -1 - index).join("."));
    const constructor = `${key}.${path.at(-1)}`;
    // Every target that excludes this key must also exclude the key that is reported instead.
    const reported = [constructor, ...parents].find(
      (other) => exact.has(other) && date <= dateOf(other),
    );
    if (reported) return reported;
    const alias = REPORTED_AS.get(key);
    return alias && date <= dateOf(alias) ? detection(alias) : undefined;
  }

  const firstYear =
    [...keys.values()]
      .map(({ date }) => date)
      .sort()[0]
      ?.slice(0, 4) ?? "";
  return [...keys]
    .filter(([, { date }]) => date.slice(0, 4) > firstYear)
    .map(([key, { featureId }]) => ({ key, featureId, detectedBy: detection(key) }));
}

/** @param {ReturnType<typeof accountForJavaScriptKeys>} accounts */
export function findProblems(accounts) {
  const undetected = accounts.filter(({ detectedBy }) => !detectedBy);
  const reasons = UNDETECTED_KEYS.flatMap(({ keys }) => keys);
  return {
    missing: undetected.filter(({ key }) => !reasons.some((pattern) => pattern.test(key))),
    stale: [
      ...reasons.filter((pattern) => !undetected.some(({ key }) => pattern.test(key))).map(String),
      ...[...REPORTED_AS.keys()].filter(
        (key) => !accounts.some((account) => account.key === key && account.detectedBy !== key),
      ),
    ],
  };
}

export function readBuiltinDescriptors() {
  const file = new URL("../../src/baseline/data/descriptors.jsbi.ts", import.meta.url);
  const match = /=\s*(\[[\s\S]*\]);\s*export default /.exec(readFileSync(file, "utf8"));
  if (!match) throw new Error(`Failed to parse descriptor array: ${file}`);
  return /** @type {Detection[]} */ (JSON.parse(match[1]));
}

function main() {
  const accounts = accountForJavaScriptKeys(features, mapping, readBuiltinDescriptors());
  const { missing, stale } = findProblems(accounts);

  const outFlag = process.argv.indexOf("--out");
  if (outFlag !== -1) {
    const byFeature = Map.groupBy(missing, ({ featureId }) => featureId);
    const report = [...byFeature].map(([id, keys]) => {
      const feature = features[id];
      return { id, name: "name" in feature ? feature.name : id, keys: keys.map(({ key }) => key) };
    });
    writeFileSync(
      resolve(process.argv[outFlag + 1]),
      `${JSON.stringify({ missing: report }, null, 2)}\n`,
    );
  }

  for (const { key, featureId } of missing) {
    console.error(`[check:mapping] ${key} (${featureId}) can never be reported.`);
  }
  for (const entry of stale) console.error(`[check:mapping] ${entry} excuses no key.`);
  if (missing.length + stale.length > 0) {
    console.error(
      "[check:mapping] Detect the key in syntax.ts or manual-descriptors.mjs, or give its reason in javascript-keys.mjs.",
    );
    process.exitCode = 1;
    return;
  }
  const detected = accounts.filter(({ detectedBy }) => detectedBy).length;
  console.log(
    `[check:mapping] OK (detected=${detected}, undetected=${accounts.length - detected})`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
