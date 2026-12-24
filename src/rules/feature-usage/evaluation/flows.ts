/** How the values in a call of a collection's method meet what the collection has. */
export interface Flow {
  /** Whether the arguments become items, or their items do. */
  readonly stores?: true;
  /** The parameters of a callback that get items. */
  readonly passes?: readonly number[];
  /** What the call gives: an item, a collection of items or of what a callback returns, or itself. */
  readonly gives?: "item" | "items" | "results" | "itself" | "text";
  /** Whether the collection changes. */
  readonly writes?: true;
}

const stores: Flow = { stores: true, writes: true };
const item: Flow = { gives: "item" };
const takes: Flow = { gives: "item", writes: true };
const orders: Flow = { gives: "itself", writes: true };
const replaces: Flow = { stores: true, gives: "itself", writes: true };
const items: Flow = { gives: "items" };
const visits: Flow = { passes: [0] };
const text: Flow = { gives: "text" };
const nothing: Flow = {};

/** The methods of arrays, maps, sets, references and strings, by their names. */
export const flows: ReadonlyMap<string, Flow> = new Map(
  Object.entries<Flow>({
    ...{ at: item, pop: takes, shift: takes, get: item, deref: item, next: items },
    ...{ entries: items, keys: items, values: items, slice: items, toReversed: items, flat: items },
    ...{ push: stores, unshift: stores, copyWithin: orders, reverse: orders },
    ...{ clear: { writes: true }, delete: { writes: true } },
    ...{ has: nothing, includes: nothing, indexOf: nothing },
    ...{ endsWith: nothing, lastIndexOf: nothing, startsWith: nothing },
    ...{ charAt: text, join: text, replaceAll: text, split: text, substring: text },
    ...{ toLowerCase: text, toUpperCase: text, trim: text, trimEnd: text, trimStart: text },
    ...{ add: replaces, set: replaces, fill: replaces },
    ...{ concat: { stores: true, gives: "items" }, toSpliced: { stores: true, gives: "items" } },
    ...{ with: { stores: true, gives: "items" } },
    splice: { stores: true, gives: "items", writes: true },
    ...{ every: visits, some: visits, findIndex: visits, findLastIndex: visits },
    forEach: visits,
    ...{ find: { passes: [0], gives: "item" }, findLast: { passes: [0], gives: "item" } },
    filter: { passes: [0], gives: "items" },
    ...{ map: { passes: [0], gives: "results" }, flatMap: { passes: [0], gives: "results" } },
    ...{ sort: { passes: [0, 1], ...orders }, toSorted: { passes: [0, 1], gives: "items" } },
    ...{ reduce: { passes: [1], gives: "item" }, reduceRight: { passes: [1], gives: "item" } },
  }),
);
