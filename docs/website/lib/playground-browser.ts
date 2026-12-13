import {
  type BaselineTarget,
  isReleaseVersion,
  type LintDiagnostic,
  type PlaygroundLanguage,
} from "./editor-lint";

export type PlaygroundRun = {
  messages: readonly LintDiagnostic[];
  versions: { plugin: string; eslint: string };
};

const typescriptUnavailable = "The TypeScript adapter is unavailable.";

const sandbox = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src blob: 'unsafe-inline' 'unsafe-eval'; worker-src blob:; connect-src 'none'; base-uri 'none'">
<script>
function start(event) {
  if (event.source !== parent || event.data?.kind !== "start" || !event.ports[0]) return;
  removeEventListener("message", start);
  const port = event.ports[0];
  const url = URL.createObjectURL(new Blob([event.data.script], { type: "text/javascript" }));
  const release = () => URL.revokeObjectURL(url);
  function fail() {
    release();
    port.postMessage({ fatal: true });
  }
  try {
    const worker = new Worker(url);
    worker.addEventListener("message", release, { once: true });
    worker.onmessage = (message) => port.postMessage(message.data);
    worker.onerror = fail;
    port.onmessage = (message) => worker.postMessage(message.data);
  } catch {
    fail();
  }
}
addEventListener("message", start);
</script>`;

function position(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function diagnostic(value: unknown): value is LintDiagnostic {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<LintDiagnostic>;
  return (
    position(item.line) &&
    position(item.column) &&
    (item.endLine === null || position(item.endLine)) &&
    (item.endColumn === null || position(item.endColumn)) &&
    (item.severity === 1 || item.severity === 2) &&
    (item.kind === "baseline" || item.kind === "syntax") &&
    typeof item.message === "string"
  );
}

function complete(value: unknown, plugin: string): value is PlaygroundRun {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<PlaygroundRun>;
  return (
    item.versions?.plugin === plugin &&
    isReleaseVersion(item.versions.eslint) &&
    Array.isArray(item.messages) &&
    item.messages.every(diagnostic)
  );
}

async function openRuntime(signal: AbortSignal, language: PlaygroundLanguage) {
  const response = await fetch("/api/playground-worker", {
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("The latest browser runtime is unavailable.");

  const version = response.headers.get("X-Playground-Version");
  const checkedAt = Date.parse(response.headers.get("X-Playground-Checked-At") ?? "");
  const seconds = Number(response.headers.get("X-Playground-Revalidate-Seconds"));
  if (
    !isReleaseVersion(version) ||
    !Number.isFinite(checkedAt) ||
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 60
  ) {
    throw new Error("The runtime did not report a verified release.");
  }

  const checkedVersion = version;
  let script = await response.text();
  if (language === "ts") {
    const adapter = await fetch("/playground-typescript.js", {
      signal,
    }).catch((error: unknown) => {
      signal.throwIfAborted();
      throw new Error(typescriptUnavailable, { cause: error });
    });
    if (!adapter.ok) throw new Error(typescriptUnavailable);
    script = `${await adapter.text()}\n;\n${script}`;
  }
  signal.throwIfAborted();

  const frame = document.createElement("iframe");
  frame.title = "ESLint browser sandbox";
  frame.hidden = true;
  frame.sandbox.add("allow-scripts");
  frame.srcdoc = sandbox;

  const { port1, port2 } = new MessageChannel();
  const expiresAt = Math.min(checkedAt, Date.now()) + seconds * 1_000;
  let usable = true;
  let nextId = 0;
  port1.addEventListener("message", (event) => {
    if (event.data?.fatal === true) usable = false;
  });
  port1.start();

  frame.addEventListener(
    "load",
    () => {
      frame.contentWindow?.postMessage({ kind: "start", script }, "*", [port2]);
    },
    { once: true },
  );
  document.body.append(frame);

  function retire() {
    usable = false;
    port1.close();
    frame.remove();
  }

  signal.addEventListener("abort", retire, { once: true });

  return {
    get valid() {
      return usable && Date.now() < expiresAt;
    },
    run(code: string, available: BaselineTarget, runSignal: AbortSignal): Promise<PlaygroundRun> {
      return new Promise((resolve, reject) => {
        runSignal.throwIfAborted();
        signal.throwIfAborted();
        const id = ++nextId;

        function cleanup() {
          window.clearTimeout(timeout);
          port1.removeEventListener("message", receive);
          runSignal.removeEventListener("abort", cancel);
          signal.removeEventListener("abort", cancel);
        }

        function cancel() {
          cleanup();
          reject(runSignal.reason ?? signal.reason);
        }

        function receive(event: MessageEvent) {
          if (event.data?.fatal !== true && event.data?.id !== id) return;
          cleanup();
          if (complete(event.data, checkedVersion)) {
            resolve({
              messages: event.data.messages,
              versions: event.data.versions,
            });
          } else {
            retire();
            reject(
              new Error(
                language === "ts" && event.data?.error === typescriptUnavailable
                  ? typescriptUnavailable
                  : "The browser check did not complete.",
              ),
            );
          }
        }

        const timeout = window.setTimeout(() => {
          cleanup();
          retire();
          reject(new Error("The browser check timed out."));
        }, 12_000);

        port1.addEventListener("message", receive);
        runSignal.addEventListener("abort", cancel, { once: true });
        signal.addEventListener("abort", cancel, { once: true });
        port1.postMessage({ id, code, available, language });
      });
    },
  };
}

export function createPlaygroundClient() {
  const current: Partial<
    Record<
      PlaygroundLanguage,
      { controller: AbortController; open: ReturnType<typeof openRuntime> }
    >
  > = {};

  function retire(language: PlaygroundLanguage) {
    current[language]?.controller.abort();
    delete current[language];
  }

  function close() {
    retire("js");
    retire("ts");
  }

  function open(language: PlaygroundLanguage) {
    const existing = current[language];
    if (existing) return existing.open;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort(new Error("The browser runtime timed out."));
    }, 35_000);
    const runtime = openRuntime(controller.signal, language)
      .catch((error: unknown) => {
        if (current[language]?.controller === controller) retire(language);
        throw error;
      })
      .finally(() => window.clearTimeout(timeout));
    current[language] = { controller, open: runtime };
    return runtime;
  }

  return {
    close,
    async run(
      code: string,
      available: BaselineTarget,
      signal: AbortSignal,
      language: PlaygroundLanguage = "js",
    ) {
      const request = open(language);
      let runtime = await request;
      signal.throwIfAborted();
      if (!runtime.valid) {
        if (current[language]?.open === request) retire(language);
        runtime = await open(language);
      }
      return runtime.run(code, available, signal);
    },
  };
}

export type RunLint = ReturnType<typeof createPlaygroundClient>["run"];
