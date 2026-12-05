import { existsSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Marked } from "marked";
import { defineConfig, type Plugin } from "vite";

const LEGAL_QUERY = "?legal";

function installedVersion(mediapipePackage: string): string {
  const manifest = readFileSync(`node_modules/@mediapipe/${mediapipePackage}/package.json`, "utf8");
  return (JSON.parse(manifest) as { version: string }).version;
}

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

// Vite's dev server injects <style> tags for imported CSS, which the production
// style-src 'self' blocks. Everything else in the policy stays as shipped.
function devHeaders(): Record<string, string> {
  const headers = previewHeaders();
  const csp = headers["Content-Security-Policy"] ?? "";
  headers["Content-Security-Policy"] = csp.replace(
    "style-src 'self'",
    "style-src 'self' 'unsafe-inline'",
  );
  return headers;
}

// Resolve first, then check the result stays inside public/, so no spelling of ".." escapes.
function publicFileFor(publicDir: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch (err) {
    // A stray "%" is a bad request, not a server fault.
    if (err instanceof URIError) return null;
    throw err;
  }
  const file = resolve(publicDir, "." + decoded);
  return file.startsWith(publicDir + sep) && existsSync(file) ? file : null;
}

// MediaPipe dynamic-imports its wasm loader from /public inside a module worker.
// The dev server's transform step rejects public files imported from code, so
// the loader is served as-is. Production serves it statically and is unaffected.
function servePublicMediapipe(): Plugin {
  const publicDir = resolve("public");
  return {
    name: "serve-public-mediapipe",
    apply: "serve",
    configureServer(server) {
      // Node's http types are not installed here, so the request and response are typed by shape.
      server.middlewares.use((request: unknown, response: unknown, next: () => void) => {
        const req = request as { url?: string };
        const res = response as {
          statusCode: number;
          setHeader(name: string, value: string): void;
          end(body?: Uint8Array): void;
        };
        const path = (req.url ?? "").split("?")[0] ?? "";
        if (
          !(path.startsWith("/mediapipe/vision-") || path.startsWith("/mediapipe/audio-")) ||
          !path.endsWith(".js")
        ) {
          next();
          return;
        }
        const file = publicFileFor(publicDir, path);
        if (file === null) {
          // next() would let Vite's SPA fallback answer index.html, which a worker would then
          // try to run as the wasm loader.
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "text/javascript");
        res.end(readFileSync(file));
      });
    },
  };
}

// Legal pages are our own Markdown, but the credits page takes pasted upstream text. Rendering at
// build time with raw HTML dropped means the bundle holds only Markdown-generated tags, and marked
// stays out of the browser.
function legalMarkdown(): Plugin {
  const markdown = new Marked({
    renderer: {
      html: () => "",
    },
  });
  return {
    name: "legal-markdown",
    load(id) {
      if (!id.endsWith(LEGAL_QUERY)) return null;
      const file = id.slice(0, -LEGAL_QUERY.length);
      this.addWatchFile(file);
      const html = markdown.parse(readFileSync(file, "utf8"), { async: false });
      return `export default ${JSON.stringify(html)};`;
    },
  };
}

export default defineConfig({
  plugins: [servePublicMediapipe(), legalMarkdown()],
  define: {
    __VISION_WASM_VERSION__: JSON.stringify(installedVersion("tasks-vision")),
    __AUDIO_WASM_VERSION__: JSON.stringify(installedVersion("tasks-audio")),
  },
  build: { target: "es2022", sourcemap: true },
  worker: { format: "es" },
  server: { port: 5173, headers: devHeaders() },
  preview: { headers: previewHeaders() },
});
