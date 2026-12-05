// vite.config.ts reads public/_headers at config time. Declaring the one
// function used avoids pulling all of @types/node into browser code.
declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function readFileSync(path: string): Uint8Array;
}
