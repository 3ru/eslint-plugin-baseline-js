export const PLAYGROUND_RUNTIME: Readonly<{
  eslint: "10.16.0";
  esx: "9.7.0";
  eslintUtils: "4.10.1";
}>;

export function buildPlaygroundWorker(release: { version: string; entry: string }): Promise<string>;
