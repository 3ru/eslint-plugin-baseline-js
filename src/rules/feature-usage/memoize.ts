/** Keeps the answer for each key as long as the returned function lives. */
export function memoize<Key, Result>(compute: (key: Key) => Result): (key: Key) => Result {
  const known = new Map<Key, Result>();
  return (key) => {
    let result = known.get(key);
    if (result === undefined && !known.has(key)) {
      result = compute(key);
      known.set(key, result);
    }
    return result as Result;
  };
}

export function once<Result>(compute: () => Result): () => Result {
  let ready = false;
  let value: Result;
  return () => {
    if (!ready) {
      value = compute();
      ready = true;
    }
    return value;
  };
}

/** The value of a key in a map, which gets a new one if it has none. */
export function entryOf<Key, Entry>(map: Map<Key, Entry>, key: Key, create: () => Entry): Entry {
  let entry = map.get(key);
  if (!entry) {
    entry = create();
    map.set(key, entry);
  }
  return entry;
}
