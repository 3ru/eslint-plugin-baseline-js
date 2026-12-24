import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ESLint } from "eslint";
import { expect, it } from "vitest";
import { createConsumerProject, repository } from "./utils/consumer-project";

// Both APIs are discouraged, so they keep Limited availability and every target reports them.
const untyped = "new Date().getYear()";
const typed = 'document.execCommand("copy" satisfies string)';
const sources = {
  "script.js": untyped,
  "module.mjs": untyped,
  "common.cjs": untyped,
  "component.jsx": `<a>{${untyped}}</a>`,
  "source.ts": typed,
  "view.tsx": `<a>{${typed}}</a>`,
  "module.mts": typed,
  "common.cts": typed,
};

const javascript = ["script.js", "module.mjs", "common.cjs"];
const checkedFiles: Record<string, string[]> = {
  "flat-basic.eslint.config.mjs": javascript,
  "flat-full-baseline.eslint.config.mjs": [...javascript, "component.jsx"],
  "flat-recommended.eslint.config.mjs": [...javascript, "component.jsx"],
  "flat-recommended-ts.eslint.config.mjs": ["source.ts", "view.tsx", "module.mts", "common.cts"],
  "flat-year-2020.eslint.config.mjs": javascript,
};

const examples = readdirSync(join(repository, "examples")).filter((name) => name.endsWith(".mjs"));

it.each(examples)("%s reports each file once", async (example) => {
  const cwd = await createConsumerProject({
    ...Object.fromEntries(Object.entries(sources).map(([name, code]) => [`src/${name}`, code])),
    "tsconfig.json": '{ "compilerOptions": { "jsx": "preserve", "types": [] } }',
    "eslint.config.mjs": readFileSync(join(repository, "examples", example), "utf8"),
  });
  const eslint = new ESLint({ cwd });
  const reports = (await eslint.lintFiles(["src"])).flatMap(({ filePath, messages }) =>
    messages.map(({ message }) => [basename(filePath), message]),
  );
  const report = expect.stringMatching(/ Feature ID: (date-get-year-set-year|execcommand)\.$/);
  expect(reports.sort()).toEqual([...checkedFiles[example]].sort().map((file) => [file, report]));
});
