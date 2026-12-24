import { readFileSync } from "node:fs";

/** @typedef {import("../../src/baseline/types").GeneratedDescriptor} GeneratedDescriptor */

/** @param {"api" | "jsbi"} namespace @returns {GeneratedDescriptor[]} */
export function readDescriptors(namespace) {
  const file = new URL(`../../src/baseline/data/descriptors.${namespace}.ts`, import.meta.url);
  const array = /=\s*(\[[\s\S]*\]);\s*export default /.exec(readFileSync(file, "utf8"));
  if (!array) throw new Error(`Failed to parse descriptor array: ${file}`);
  return JSON.parse(array[1]);
}
