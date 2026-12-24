import ts from "typescript";
import { createLibraryProgram } from "../data/library-program.mjs";

/**
 * What TypeScript's DOM library declares for an interface with `addEventListener`: the events it
 * hears, such as the keys of `WindowEventMap`, those of them with an `on` attribute, and what the
 * interface extends, nearest first.
 *
 * @typedef {{
 *   types: ReadonlySet<string>, handled: ReadonlySet<string>, lineage: readonly string[],
 * }} LibraryEvents
 */

/** @returns {ReadonlyMap<string, LibraryEvents>} */
export function readLibraryEvents() {
  const { checker, location } = createLibraryProgram();

  /** @param {ts.InterfaceType} type @returns {string[]} */
  function lineageOf(type) {
    const inherited = checker
      .getBaseTypes(type)
      .flatMap((parent) => (parent.isClassOrInterface() ? lineageOf(parent) : []));
    return [type.symbol.name, ...inherited];
  }

  /** @param {ts.Signature} signature */
  function typesIn(signature) {
    const [parameter] = signature.getTypeParameters() ?? [];
    const keys = parameter && checker.getBaseConstraintOfType(parameter);
    const names = keys?.isUnion() ? keys.types : [keys];
    return names.flatMap((name) => (name?.isStringLiteral() ? name.value : []));
  }

  return new Map(
    checker.getSymbolsInScope(location, ts.SymbolFlags.Interface).flatMap((symbol) => {
      const type = checker.getDeclaredTypeOfSymbol(symbol);
      const listen = type.getProperty("addEventListener");
      if (!listen || !type.isClassOrInterface()) return [];
      const signatures = checker.getTypeOfSymbolAtLocation(listen, location).getCallSignatures();
      const types = new Set(signatures.flatMap(typesIn));
      const handled = new Set([...types].filter((name) => type.getProperty(`on${name}`)));
      return [[symbol.name, { types, handled, lineage: lineageOf(type) }]];
    }),
  );
}
