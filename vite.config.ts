// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

const githubPages = process.env.GITHUB_PAGES === "true";
// Custom domain (641.pt) serves from site root — do not use the repo name as base.
const base = "/";

const STATIC_SUBAPPS = new Set(["estudio", "simulador"]);

/** Serve static HTML subapps in public/<name>/ before TanStack Start's SSR router intercepts them in dev. */
function servePublicSubappsPlugin(): Plugin {
  return {
    name: "serve-public-subapps",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? "/";
        const [pathname, search = ""] = rawUrl.split("?");
        const match = /^\/(estudio|simulador)(\/?)$/.exec(pathname);
        if (!match || !STATIC_SUBAPPS.has(match[1])) return next();

        if (!match[2]) {
          res.statusCode = 302;
          res.setHeader("Location", `${pathname}/${search ? `?${search}` : ""}`);
          res.end();
          return;
        }

        const htmlPath = path.resolve(process.cwd(), "public", match[1], "index.html");
        if (!fs.existsSync(htmlPath)) return next();

        res.statusCode = 200;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        fs.createReadStream(htmlPath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [servePublicSubappsPlugin()],
  vite: {
    base,
    optimizeDeps: {
      // @tanstack/react-store imports this CommonJS shim as ESM in dev.
      include: ["use-sync-external-store/shim/with-selector"],
    },
  },
  // Nitro targets Cloudflare by default (Lovable). Disable it for static GitHub Pages builds
  // so TanStack Start can prerender an SPA shell under dist/client.
  nitro: githubPages ? false : undefined,
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    server: { entry: "server" },
    ...(githubPages
      ? {
          spa: {
            enabled: true,
            prerender: {
              // GitHub Pages serves index.html for `/` and 404.html for unknown routes.
              outputPath: "/index.html",
            },
          },
        }
      : {}),
  },
});
