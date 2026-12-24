import { promises as fs } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterAll, beforeAll, expect, it } from "vitest";
import { examples } from "./fixtures/typed-detection";
import { createTypedFixture, lintTypedFixture, type TypedFixture } from "./utils/typed-fixture";

const cases = examples.map((example, index) => {
  const [expectation, feature, source] = example;
  return { name: `case${index}`, title: `${expectation} [${feature}] ${source}`, source, example };
});
let fixture: TypedFixture;

beforeAll(async () => {
  const imports = cases.map(({ name }) => `import "./${name}";`);
  const files = Object.fromEntries(
    cases.map(({ name, source }) => [`${name}.ts`, `${source}\nexport {};\n`]),
  );
  fixture = await createTypedFixture(imports.join("\n"), {
    target: "ESNext",
    lib: ["ESNext", "DOM", "DOM.Iterable"],
    files,
  });
  const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
  expect(
    ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
  ).toEqual([]);
});

const observations: string[] = [];
let matched = 0;
let observed = 0;

afterAll(async () => {
  if (fixture) await fs.rm(fixture.root, { recursive: true, force: true });
  if (observed > 0) {
    console.info(
      [`Typed API examples under review: ${matched} of ${observed} matched`, ...observations].join(
        "\n",
      ),
    );
  }
});

it.each(cases)("$title", async ({ name, example }) => {
  const [expectation, feature, source, token] = example;
  const messages = await lintTypedFixture(
    { ...fixture, samplePath: join(fixture.root, `${name}.ts`) },
    {
      available: 2020,
      includeWebApis: { preset: "type-aware" },
      includeJsBuiltins: { preset: "type-aware" },
      ignoreFeatures: ["class-syntax"],
    },
  );
  expect(messages.filter((message) => message.fatal || !message.ruleId)).toEqual([]);
  if (expectation === "silent") {
    expect(messages).toEqual([]);
    return;
  }
  const ids = messages.map(({ message }) => message.match(/Feature ID: ([\w-]+)\.$/)?.[1]);
  if (expectation === "observe") {
    observed++;
    if (ids.includes(feature)) matched++;
    for (const [i, message] of messages.entries()) {
      observations.push(`[${ids[i]} at ${message.line}:${message.column}] ${source}`);
    }
    return;
  }
  expect(ids).toEqual([feature].flat());
  const column = source.lastIndexOf(token) + 1;
  for (const message of messages) {
    expect(message).toMatchObject({
      line: 1,
      column,
      endLine: 1,
      endColumn: column + token.length,
    });
  }
});
