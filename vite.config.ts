import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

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

// MediaPipe dynamic-imports its wasm loader from /public inside a module worker.
// The dev server's transform step rejects public files imported from code, so
// the loader is served as-is. Production serves it statically and is unaffected.
function servePublicMediapipe(): Plugin {
  return {
    name: "serve-public-mediapipe",
    apply: "serve",
    configureServer(server) {
      // Node's http types are not installed here, so the request and response are typed by shape.
      server.middlewares.use((request: unknown, response: unknown, next: () => void) => {
        const req = request as { url?: string };
        const res = response as {
          setHeader(name: string, value: string): void;
          end(body: Uint8Array): void;
        };
        const path = (req.url ?? "").split("?")[0] ?? "";
        if (
          !(path.startsWith("/mediapipe/vision/") || path.startsWith("/mediapipe/audio/")) ||
          !path.endsWith(".js") ||
          path.includes("..")
        ) {
          next();
          return;
        }
        res.setHeader("Content-Type", "text/javascript");
        res.end(readFileSync(`public${path}`));
      });
    },
  };
}

export default defineConfig({
  plugins: [servePublicMediapipe()],
  build: { target: "es2022", sourcemap: true },
  worker: { format: "es" },
  server: { port: 5173 },
  preview: { headers: previewHeaders() },
});
