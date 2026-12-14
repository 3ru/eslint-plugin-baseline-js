import { promises as fs } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import apiDescriptors from "../src/baseline/data/descriptors.api";
import { compatReportedUnder, compatYearPolicyMessage } from "./utils/policy";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

describe.each([
  { name: "DOM", lib: "DOM", declaration: "lib.dom.d.ts" },
  { name: "Web Worker", lib: "WebWorker", declaration: "lib.webworker.d.ts" },
])("Web API $name declaration corpus", ({ name, lib, declaration }) => {
  it("detects declared instance members on direct, nullable, generic and inherited receivers", async () => {
    // Generate and lint the same declarations even when the compilers bundle different Web APIs.
    const packageName = `@typescript/lib-${lib.toLowerCase()}`;
    const libraryFile = new URL(import.meta.resolve(`typescript/lib/${declaration}`));
    const fixture = await createTypedFixture("", {
      lib: ["ES2023", lib],
      libReplacement: true,
      files: {
        [`node_modules/${packageName}/package.json`]: JSON.stringify({
          name: packageName,
          types: declaration,
        }),
        [`node_modules/${packageName}/${declaration}`]: await fs.readFile(libraryFile, "utf8"),
      },
    });
    try {
      const declarationProgram = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
      const checker = declarationProgram.getTypeChecker();
      const library = declarationProgram
        .getSourceFiles()
        .find((source) => source.fileName.endsWith(`/${declaration}`));
      expect(library).toBeDefined();
      if (!library) return;
      const interfaces = new Map<string, { type: ts.Type; requiredTypeArguments: number }>();
      for (const statement of library.statements) {
        if (!ts.isInterfaceDeclaration(statement)) continue;
        const symbol = checker.getSymbolAtLocation(statement.name);
        if (!symbol) continue;
        interfaces.set(statement.name.text, {
          type: checker.getDeclaredTypeOfSymbol(symbol),
          requiredTypeArguments: (statement.typeParameters ?? []).filter(
            (parameter) => !parameter.default,
          ).length,
        });
      }
      const symbolConstructor = checker.resolveName("Symbol", library, ts.SymbolFlags.Value, false);
      if (!symbolConstructor) throw new Error("Missing Symbol constructor in corpus library");
      const symbolKeys = new Map<string, ts.__String>();
      for (const key of checker
        .getTypeOfSymbolAtLocation(symbolConstructor, library)
        .getProperties()) {
        const type = checker.getTypeOfSymbolAtLocation(key, library);
        if (type.flags & ts.TypeFlags.UniqueESSymbol) {
          symbolKeys.set(`@@${key.getName()}`, (type as ts.UniqueESSymbolType).escapedName);
        }
      }
      function hasProperty(type: ts.Type, prop: string): boolean {
        if (!prop.startsWith("@@")) return !!checker.getPropertyOfType(type, prop);
        const key = symbolKeys.get(prop);
        return checker.getPropertiesOfType(type).some((property) => property.escapedName === key);
      }
      const instanceDescriptors = apiDescriptors.filter(
        (descriptor) => descriptor.kind === "instanceMember",
      );
      const descriptors = instanceDescriptors.filter((descriptor) => {
        const owner = interfaces.get(descriptor.iface);
        return owner && hasProperty(owner.type, descriptor.prop);
      });
      const missingInterface = instanceDescriptors.filter(
        (descriptor) => !interfaces.has(descriptor.iface),
      ).length;
      const missingMember = instanceDescriptors.length - missingInterface - descriptors.length;
      console.info(
        `Web API ${name} corpus: ${descriptors.length} resolvable instance descriptors; ` +
          `${missingInterface} owners and ${missingMember} members unavailable in ${declaration}.`,
      );
      expect(descriptors.length).toBeGreaterThan(0);

      const rows = ["direct", "nullable", "generic"].flatMap((form) =>
        descriptors.map((descriptor) => ({ form, descriptor, receiver: descriptor.iface })),
      );
      const descriptorsByInterface = new Map<string, typeof descriptors>();
      for (const descriptor of descriptors) {
        const members = descriptorsByInterface.get(descriptor.iface) ?? [];
        members.push(descriptor);
        descriptorsByInterface.set(descriptor.iface, members);
      }
      const inheritedRows: typeof rows = [];
      for (const [receiver, owner] of interfaces) {
        const pending = [{ type: owner.type, depth: 0 }];
        const visited = new Set<ts.Type>();
        for (let index = 0; index < pending.length; index++) {
          const current = pending[index];
          if (!current || visited.has(current.type)) continue;
          visited.add(current.type);
          if (current.depth > 2) {
            const name = current.type.getSymbol()?.getName() ?? "";
            for (const descriptor of descriptorsByInterface.get(name) ?? []) {
              if (!hasProperty(owner.type, descriptor.prop)) continue;
              const represented = pending.flatMap(({ type, depth }) =>
                (descriptorsByInterface.get(type.getSymbol()?.getName() ?? "") ?? [])
                  .filter((candidate) => candidate.prop === descriptor.prop)
                  .map((candidate) => ({ descriptor: candidate, depth })),
              );
              const nearestDepth = Math.min(...represented.map(({ depth }) => depth));
              const nearest = represented.filter(({ depth }) => depth === nearestDepth);
              if (new Set(nearest.map(({ descriptor }) => descriptor.iface)).size !== 1) continue;
              for (const { descriptor: exact } of nearest) {
                inheritedRows.push({ form: "inherited", descriptor: exact, receiver });
              }
            }
          }
          for (const base of current.type.getBaseTypes?.() ?? []) {
            pending.push({ type: base, depth: current.depth + 1 });
          }
        }
      }
      console.info(
        `Web API ${name} corpus: ${inheritedRows.length} deeply inherited member cases.`,
      );
      expect(inheritedRows.length).toBeGreaterThan(0);
      rows.push(...inheritedRows);
      const featureIds = new Set(rows.map(({ descriptor }) => descriptor.featureId));
      const declaredStart = rows.length;
      const declaredMembers = new Map<string, typeof instanceDescriptors>();
      for (const descriptor of instanceDescriptors) {
        const { iface, prop, requiresLibraryDeclaration } = descriptor;
        const owner = interfaces.get(iface);
        if (!owner || requiresLibraryDeclaration || hasProperty(owner.type, prop)) continue;

        featureIds.add(descriptor.featureId);
        const key = `${iface}.${prop}`;
        const owners = declaredMembers.get(key);
        if (owners) {
          owners.push(descriptor);
          continue;
        }
        declaredMembers.set(key, [descriptor]);
        rows.push({ form: "intersection", descriptor, receiver: iface });
      }
      const source = rows.map(({ form, descriptor, receiver }, index) => {
        const owner = interfaces.get(receiver);
        // never satisfies required constraints while preserving the interface receiver.
        const typeArguments = owner?.requiredTypeArguments
          ? `<${Array(owner.requiredTypeArguments).fill("never").join(", ")}>`
          : "";
        const typeName = `${receiver}${typeArguments}`;
        const key = descriptor.prop.startsWith("@@")
          ? `Symbol.${descriptor.prop.slice(2)}`
          : JSON.stringify(descriptor.prop);
        const property = /^[A-Za-z_$][\w$]*$/.test(descriptor.prop)
          ? `.${descriptor.prop}`
          : `[${key}]`;
        if (form === "intersection") {
          return `declare var value${index}: ${typeName} & { [${key}]: unknown }; value${index}${property};`;
        }
        if (form === "generic") {
          return `function probe${index}<T extends ${typeName}>(value: T) { value${property}; }`;
        }
        if (form === "nullable") {
          const optionalProperty = property.startsWith(".") ? `?${property}` : `?.${property}`;
          return `declare const value${index}: ${typeName} | null; value${index}${optionalProperty};`;
        }
        return `declare const value${index}: ${typeName}; value${index}${property};`;
      });
      await fs.writeFile(fixture.samplePath, `${source.join("\n")}\nexport {};\n`);
      const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
      expect(
        ts
          .getPreEmitDiagnostics(program)
          .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
      ).toEqual([]);
      const messages = await lintTypedFixture(fixture, {
        available: 0,
        includeWebApis: {
          preset: "type-aware",
          only: [...featureIds],
        },
        includeJsBuiltins: false,
      });
      expect(messages.filter((message) => message.fatal)).toEqual([]);
      const featuresByLine = new Map<number, Set<string>>();
      for (const message of messages) {
        if (message.ruleId !== "baseline-js/use-baseline") continue;
        const featureId = message.message.match(/\. Feature ID: ([a-z0-9-]+)\.$/)?.[1];
        if (!featureId) continue;
        const features = featuresByLine.get(message.line) ?? new Set<string>();
        features.add(featureId);
        featuresByLine.set(message.line, features);
      }
      const declaredMessages = messages.filter((message) => message.line > declaredStart);
      const expected = [...declaredMembers.values()].flatMap((owners, index) =>
        owners
          .filter(({ featureId, compatKey }) => compatReportedUnder(featureId, compatKey, 0))
          .map(({ featureId, compatKey, prop, iface }) => [
            declaredStart + index + 1,
            compatYearPolicyMessage(
              featureId,
              compatKey,
              0,
              `The '${prop.startsWith("@@") ? `[Symbol.${prop.slice(2)}]` : prop}' member of ${iface} instances`,
            ),
          ]),
      );
      expect(declaredMessages.map(({ line, message }) => [line, message])).toEqual(expected);
      console.info(
        `Web API ${name} corpus: ${declaredMembers.size} Web IDL members supplied by an intersection.`,
      );
      const missing = rows
        .slice(0, declaredStart)
        .map(({ form, descriptor, receiver }, index) => ({
          form,
          descriptor,
          receiver,
          line: index + 1,
        }))
        .filter(({ descriptor, line }) => !featuresByLine.get(line)?.has(descriptor.featureId));
      expect(missing.slice(0, 20), `${missing.length} missing Web API corpus diagnostics`).toEqual(
        [],
      );
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  }, 30000);
});
