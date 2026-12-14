import { promises as fs } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { reportingPolicyFor } from "./utils/policy";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

const declarations =
  "interface HTMLElement { headingOffset: number; headingReset: boolean; id: string; }";
const usage =
  "declare const element: HTMLElement; element.headingOffset; element.headingReset; element.id;";

describe("typed Web API detection", () => {
  it.each([true, false])(
    "reports heading offsets that the library or the program declares, library = %s",
    async (library) => {
      const source = library ? usage : `declare global { ${declarations} }\n${usage}`;
      const fixture = await createTypedFixture(source, { libReplacement: library });
      try {
        const libraryRoot = join(fixture.root, "node_modules/@typescript/lib-dom");
        if (library) {
          await fs.mkdir(libraryRoot, { recursive: true });
          await fs.writeFile(
            join(libraryRoot, "package.json"),
            JSON.stringify({ name: "@typescript/lib-dom", version: "1.0.0", types: "index.d.ts" }),
          );
          await fs.writeFile(join(libraryRoot, "index.d.ts"), declarations);
        }
        const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
        expect(ts.getPreEmitDiagnostics(program)).toEqual([]);
        if (library) {
          const source = program.getSourceFile(await fs.realpath(join(libraryRoot, "index.d.ts")));
          expect(source && program.isSourceFileDefaultLibrary(source)).toBe(true);
        }
        const options = {
          available: reportingPolicyFor("heading-offset"),
          includeWebApis: { preset: "type-aware" as const, only: ["heading-offset"] },
        };
        const messages = await lintTypedFixture(fixture, options);
        expect(messages.some((message) => message.fatal)).toBe(false);
        expect(
          messages.map((message) => message.message.match(/Feature ID: ([\w-]+)\./)?.[1]),
        ).toEqual(["heading-offset", "heading-offset"]);
        expect(
          await lintTypedFixture(fixture, { ...options, ignoreFeatures: ["heading-offset"] }),
        ).toEqual([]);
      } finally {
        await fs.rm(fixture.root, { recursive: true, force: true });
      }
    },
  );

  it("reports members of a replacement library that splits an interface across referenced files", async () => {
    const libraryRoot = "node_modules/@typescript/lib-dom";
    const fixture = await createTypedFixture(usage, {
      libReplacement: true,
      files: {
        [`${libraryRoot}/package.json`]: '{"name":"@typescript/lib-dom","types":"index.d.ts"}',
        [`${libraryRoot}/index.d.ts`]:
          '/// <reference path="./iterable.d.ts" />\ninterface HTMLElement { headingOffset: number; id: string; }',
        [`${libraryRoot}/iterable.d.ts`]: "interface HTMLElement { headingReset: boolean; }",
      },
    });
    try {
      const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
      expect(ts.getPreEmitDiagnostics(program)).toEqual([]);
      const split = program.getSourceFile(
        await fs.realpath(join(fixture.root, libraryRoot, "iterable.d.ts")),
      );
      expect(split && program.isSourceFileDefaultLibrary(split)).toBe(false);
      const element = program
        .getTypeChecker()
        .resolveName("HTMLElement", undefined, ts.SymbolFlags.Interface, false);
      expect(element?.getDeclarations()?.[0]?.getSourceFile()).toBe(split);
      const messages = await lintTypedFixture(fixture, {
        available: reportingPolicyFor("heading-offset"),
        includeWebApis: { preset: "type-aware" as const, only: ["heading-offset"] },
      });
      expect(
        messages.map((message) => message.message.match(/Feature ID: ([\w-]+)\./)?.[1]),
      ).toEqual(["heading-offset", "heading-offset"]);
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });
});
