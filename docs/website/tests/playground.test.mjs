import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, expect, test, vi } from "vitest";
import { GET as typescriptAdapter } from "../app/playground-typescript.js/route";
import { createPlaygroundClient } from "../lib/playground-browser";
import { playgroundExamples } from "../lib/playground-examples";

function packPlugin() {
  const dir = mkdtempSync(join(tmpdir(), "baseline-playground-"));
  try {
    const [pkg] = JSON.parse(
      execFileSync(
        "npm",
        [
          "pack",
          "--json",
          "--offline",
          "--cache",
          dir,
          "--ignore-scripts",
          "--pack-destination",
          dir,
        ],
        {
          cwd: new URL("../../../", import.meta.url),
          encoding: "utf8",
        },
      ),
    );
    const tarball = `https://registry.npmjs.org/${pkg.name}/-/${pkg.filename}`;
    return {
      metadata: {
        name: pkg.name,
        version: pkg.version,
        dist: { tarball, integrity: pkg.integrity },
      },
      archive: readFileSync(join(dir, pkg.filename)),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function startWorker(script) {
  const self = { postMessage: vi.fn() };
  runInNewContext(script, {
    self,
    TextEncoder,
    TextDecoder,
    URL,
    structuredClone,
    setTimeout,
    clearTimeout,
  });
  return (code, available, language) => {
    self.postMessage.mockClear();
    self.onmessage({ data: { id: 1, code, available, language } });
    expect(self.postMessage).toHaveBeenCalledOnce();
    return self.postMessage.mock.calls[0][0];
  };
}

const { metadata, archive } = packPlugin();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

test("rejects an unexpected download URL without fetching the archive", async () => {
  const { resolvePlaygroundRelease } = await import("../lib/playground-release");
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      ...metadata,
      dist: { ...metadata.dist, tarball: "https://example.org/plugin.tgz" },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(resolvePlaygroundRelease()).rejects.toThrow(/tarball URL/);
  expect(fetch).toHaveBeenCalledOnce();
});

test("rejects a corrupt download and retries with the verified package", async () => {
  const { resolvePlaygroundRelease } = await import("../lib/playground-release");
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(new Response("corrupt"))
    .mockResolvedValueOnce(new Response(archive));
  vi.stubGlobal("fetch", fetch);
  await expect(resolvePlaygroundRelease()).rejects.toThrow(/integrity/);
  const release = await resolvePlaygroundRelease();
  expect(release.version).toBe(metadata.version);
  expect(startWorker(release.script)("URL.parse(url)", 2023, "js")).toMatchObject({
    messages: [{ kind: "baseline", line: 1, column: 5 }],
  });
}, 30_000);

test("checks the editor examples and alternatives with the packaged rule", async () => {
  const { resolvePlaygroundRelease } = await import("../lib/playground-release");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(new Response(archive)),
  );
  const { script } = await resolvePlaygroundRelease();
  const js = startWorker(script);
  const adapter = await typescriptAdapter();
  const ts = startWorker(`${await adapter.text()}\n;\n${script}`);
  for (const example of playgroundExamples) {
    const lint = example.language === "ts" ? ts : js;
    const year = example.filename === "cart.ts" ? 2015 : 2023;
    expect(lint(example.code, year, example.language), example.filename).toMatchObject({
      messages: [{ kind: "baseline" }],
    });
    expect(lint(example.alternative.code, year, example.language), example.filename).toMatchObject({
      messages: [],
    });
    // The compatibility table and the packaged rule use separately installed WebDX data.
    const { status } = example.compatibility;
    for (const target of ["widely", "newly"]) {
      const reports = target === "widely" ? status !== "widely" : status === "limited";
      expect(
        lint(example.code, target, example.language),
        `${example.filename} at ${target}`,
      ).toMatchObject({ messages: reports ? [{ kind: "baseline" }] : [] });
    }
  }
  expect(
    ts("function check(item: { difference(): void }) { item.difference(); }", 2015, "ts"),
  ).toMatchObject({
    messages: [],
  });
  expect(
    ts("function read(item: { link: string }) { return item.link; }", 2023, "ts"),
  ).toMatchObject({ messages: [] });
  expect(ts("function html(s: string) { return s.link('url'); }", 2023, "ts")).toMatchObject({
    messages: [{ kind: "baseline", line: 1 }],
  });
  expect(ts("let x: number =\n}", 2023, "ts")).toMatchObject({
    messages: [{ kind: "syntax", line: 2, column: 1 }],
  });
}, 30_000);

test("can retry after a timeout without AbortSignal.any or AbortSignal.timeout", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("AbortSignal", class {});
  const fetch = vi
    .fn()
    .mockImplementationOnce(
      (_, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const client = createPlaygroundClient();
  const { signal } = new AbortController();
  const attempt = expect(client.run("URL.parse(url)", 2023, signal)).rejects.toThrow(/timed out/);
  await Promise.all([attempt, vi.advanceTimersByTimeAsync(35_000)]);
  await expect(client.run("URL.parse(url)", 2023, signal)).rejects.toThrow(/unavailable/);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
