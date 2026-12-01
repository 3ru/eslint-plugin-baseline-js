declare module "@webref/idl" {
  export function parseAll(): Promise<Record<string, import("webidl2").IDLRootType[]>>;
}
