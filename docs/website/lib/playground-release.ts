import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { isReleaseVersion } from "./editor-lint";
import { buildPlaygroundWorker, PLAYGROUND_RUNTIME } from "./playground-engine/build.mjs";

export const RELEASE_REVALIDATE_SECONDS = 60;

const PACKAGE_NAME = "eslint-plugin-baseline-js";
const REGISTRY = "https://registry.npmjs.org";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_METADATA_BYTES = 128 * 1024;
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 8 * 1024 * 1024;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 64;
const decoder = new TextDecoder("utf-8", { fatal: true });

type Release = {
  version: string;
  integrity: string;
  tarball: string;
  checkedAt: string;
};

type ResolvedRelease = Pick<Release, "version" | "integrity" | "checkedAt"> & {
  script: string;
};

let latest: { release: Release; expiresAt: number } | undefined;
let latestRequest: Promise<Release> | undefined;
let generated: { key: string; script: Promise<string> } | undefined;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readResponse(response: Response, limit: number): Promise<Buffer> {
  if (!response.ok || !response.body) throw new Error("Npm request failed.");
  const length = response.headers.get("content-length");
  if (length !== null && Number(length) > limit) {
    await response.body.cancel();
    throw new Error("Npm response exceeds its size limit.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("Npm response exceeds its size limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function fetchLatest(): Promise<Release> {
  const response = await fetch(`${REGISTRY}/${PACKAGE_NAME}/latest`, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data: unknown = JSON.parse(
    decoder.decode(await readResponse(response, MAX_METADATA_BYTES)),
  );
  if (
    !isObject(data) ||
    data.name !== PACKAGE_NAME ||
    !isReleaseVersion(data.version) ||
    !isObject(data.dist) ||
    typeof data.dist.integrity !== "string" ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/.test(data.dist.integrity)
  ) {
    throw new Error("Npm returned invalid release metadata.");
  }
  const tarball = `${REGISTRY}/${PACKAGE_NAME}/-/${PACKAGE_NAME}-${data.version}.tgz`;
  if (data.dist.tarball !== tarball) throw new Error("Npm returned an unexpected tarball URL.");
  return {
    version: data.version,
    integrity: data.dist.integrity,
    tarball,
    checkedAt: new Date().toISOString(),
  };
}

async function latestRelease(): Promise<Release> {
  if (latest && latest.expiresAt > Date.now()) return latest.release;
  if (latestRequest) return latestRequest;
  latestRequest = fetchLatest()
    .then((release) => {
      latest = { release, expiresAt: Date.now() + RELEASE_REVALIDATE_SECONDS * 1000 };
      return release;
    })
    .catch((error: unknown) => {
      latest = undefined;
      throw error;
    })
    .finally(() => {
      latestRequest = undefined;
    });
  return latestRequest;
}

function octal(bytes: Uint8Array): number {
  const text = decoder.decode(bytes).replace(/\0.*$/s, "").trim();
  if (!/^[0-7]+$/.test(text)) throw new Error("The npm archive has an invalid numeric field.");
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) throw new Error("The npm archive has an invalid size.");
  return value;
}

function supportsDependencies(dependencies: unknown): boolean {
  if (!isObject(dependencies)) return false;
  const count = Object.keys(dependencies).length;
  const esx = dependencies["eslint-plugin-es-x"];
  // Keep serving the published plugin while the new dependency set rolls out.
  if (count === 1) return esx === `^${PLAYGROUND_RUNTIME.esx}`;
  return (
    count === 2 &&
    esx === PLAYGROUND_RUNTIME.esx &&
    dependencies["@eslint-community/eslint-utils"] === `^${PLAYGROUND_RUNTIME.eslintUtils}`
  );
}

function packageEntry(archive: Buffer, release: Release): string {
  const unpacked = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  let offset = 0;
  let count = 0;
  let ended = false;
  let manifest: unknown;
  let entry: string | undefined;
  while (offset + 512 <= unpacked.length) {
    const header = unpacked.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      if (
        offset + 1024 > unpacked.length ||
        !unpacked.subarray(offset).every((byte) => byte === 0)
      ) {
        throw new Error("The npm archive has an invalid ending.");
      }
      ended = true;
      break;
    }
    count += 1;
    if (count > MAX_ARCHIVE_ENTRIES) throw new Error("The npm archive has too many entries.");
    let checksum = 0;
    for (let index = 0; index < header.length; index += 1) {
      checksum += index >= 148 && index < 156 ? 32 : header[index];
    }
    if (checksum !== octal(header.subarray(148, 156))) {
      throw new Error("The npm archive has an invalid checksum.");
    }
    const size = octal(header.subarray(124, 136));
    const end = offset + 512 + size;
    const next = offset + 512 + Math.ceil(size / 512) * 512;
    if (size > MAX_ENTRY_BYTES || next > unpacked.length) {
      throw new Error("The npm archive has an invalid entry size.");
    }
    const type = header[156];
    if (type !== 0 && type !== 48 && type !== 53) {
      throw new Error("The npm archive uses an unsupported entry type.");
    }
    const name = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/s, "");
    const prefix = decoder.decode(header.subarray(345, 500)).replace(/\0.*$/s, "");
    const path = prefix ? `${prefix}/${name}` : name;
    if (path === "package/package.json" || path === "package/dist/index.mjs") {
      if (type !== 0 && type !== 48)
        throw new Error("The npm package entry must be a regular file.");
      const content = unpacked.subarray(offset + 512, end);
      if (path === "package/package.json") {
        if (manifest !== undefined || size > MAX_METADATA_BYTES) {
          throw new Error("The npm archive has an invalid package manifest.");
        }
        manifest = JSON.parse(decoder.decode(content));
      } else {
        if (entry !== undefined) throw new Error("The npm archive has duplicate package entries.");
        entry = decoder.decode(content);
      }
    }
    offset = next;
  }
  if (
    !ended ||
    !isObject(manifest) ||
    manifest.name !== PACKAGE_NAME ||
    manifest.version !== release.version ||
    manifest.type !== "module" ||
    !isObject(manifest.exports) ||
    manifest.exports["."] !== "./dist/index.mjs" ||
    !supportsDependencies(manifest.dependencies) ||
    !isObject(manifest.peerDependencies) ||
    Object.keys(manifest.peerDependencies).length !== 1 ||
    manifest.peerDependencies.eslint !== ">=9.29.0 <11" ||
    manifest.optionalDependencies !== undefined ||
    manifest.bundledDependencies !== undefined ||
    manifest.bundleDependencies !== undefined ||
    entry === undefined
  ) {
    throw new Error("The latest npm release has an unsupported package shape.");
  }
  return entry;
}

async function generateWorker(release: Release): Promise<string> {
  const response = await fetch(release.tarball, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const archive = await readResponse(response, MAX_ARCHIVE_BYTES);
  const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
  if (integrity !== release.integrity)
    throw new Error("The npm tarball failed its integrity check.");
  return buildPlaygroundWorker({ version: release.version, entry: packageEntry(archive, release) });
}

export async function resolvePlaygroundRelease(): Promise<ResolvedRelease> {
  const release = await latestRelease();
  const key = `${release.version}:${release.integrity}`;
  if (!generated || generated.key !== key) {
    const script = generateWorker(release).catch((error: unknown) => {
      if (generated?.script === script) generated = undefined;
      throw error;
    });
    generated = { key, script };
  }
  return {
    version: release.version,
    integrity: release.integrity,
    checkedAt: release.checkedAt,
    script: await generated.script,
  };
}
