// vite.config.ts uses a few Node functions. Declaring only those avoids pulling
// all of @types/node into browser code.
declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function readFileSync(path: string): Uint8Array;
  export function existsSync(path: string): boolean;
}

declare module "node:path" {
  export const sep: string;
  export function resolve(...segments: string[]): string;
}
