import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

// Cloudflare reads public/_headers in production; preview serves the same
// "/*" block so CSP problems show up before deploying.
function previewHeaders(): Record<string, string> {
  const lines = readFileSync("public/_headers", "utf8").split(/\r?\n/);
  const headers: Record<string, string> = {};
  for (let i = lines.indexOf("/*") + 1; i > 0 && i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") break;
    const colon = line.indexOf(":");
    headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return headers;
}

export default defineConfig({
  build: { target: "es2022", sourcemap: true },
  worker: { format: "es" },
  server: { port: 5173 },
  preview: { headers: previewHeaders() },
});
