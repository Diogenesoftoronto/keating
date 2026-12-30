import { defineConfig, Plugin } from "vite";
import { flueBrowserRuntime } from "./scripts/flue/vite-plugin";
import { resolve } from "path";
import { applicationPublicAssetsPlugin, webBuildTarget } from "./scripts/web-build-target";
import { VitePWA } from "vite-plugin-pwa";
import react from "@vitejs/plugin-react";
import { popmelt } from "@popmelt.com/core/vite";
import nodepod from "@scelar/nodepod/vite";
import posthog from "@posthog/rollup-plugin";
import { visualizer } from "rollup-plugin-visualizer";
import { randomBytes } from "node:crypto";
import * as https from "https";
import * as http from "http";
import { buildValidatedProxyUrl } from "./server/utils/proxy-target";
import { filterAnalyticsRequest, filterAnalyticsResponse } from "./server/utils/analytics-proxy";
import {
  buildAgentRuntimeConfig,
  type ServerAgentRuntimeMode,
} from "./src/keating/agent-runtime-config";
import {
  compactShareIdFromBytes,
  isValidShareId,
  projectSharedSessionPayload,
  SHARE_ID_BYTES,
  SHARE_MAX_BYTES,
  validateSharedSessionPayload,
} from "./src/keating/share-contract";

function env(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function agentRuntimeMode(): ServerAgentRuntimeMode {
  const mode = env("KEATING_WEB_AGENT_MODE");
  return mode === "host" || mode === "remote" || mode === "cloud"
    ? mode
    : "browser-only";
}

function agentRuntimeTargetBase(mode: ServerAgentRuntimeMode): string | null {
  if (mode === "browser-only" || mode === "host") return null;
  if (mode === "remote") return env("KEATING_WEB_REMOTE_ENDPOINT");
  return env("KEATING_WEB_CLOUD_ENDPOINT") || "https://keating.help";
}

const devShareStore = new Map<string, unknown>();

function compactDevShareId() {
  return compactShareIdFromBytes(randomBytes(SHARE_ID_BYTES));
}

function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("error", reject);
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown) {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

function chatProxyPlugin(): Plugin {
  return {
    name: "chat-proxy",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

        // The full dev app runs the same Nitro APIs as production. Let Vite's
        // proxy handle all API routes before the client-only fallbacks below.
        // A partial allowlist left OAuth token exchanges trapped in our 404.
        if (devApiOrigin && pathname.startsWith("/api/")) return next();

        // Nitro serves /api/share in production. Vite dev needs the same
        // endpoint; otherwise the browser falls back to a massive compressed
        // hash URL, which is exactly what makes Discord sharing unreasonable.
        if (pathname === "/api/share") {
          if (req.method !== "POST") {
            sendJson(res, 405, { error: "Method not allowed" });
            return;
          }

          try {
            const bodyBuffer = await readRequestBody(req);
            if (bodyBuffer.byteLength > SHARE_MAX_BYTES) {
              sendJson(res, 413, { error: "Shared session is too large" });
              return;
            }
            const body = JSON.parse(bodyBuffer.toString("utf8"));
            const inputSize = Buffer.byteLength(JSON.stringify(body), "utf8");
            if (inputSize > SHARE_MAX_BYTES) {
              sendJson(res, 413, { error: "Shared session is too large" });
              return;
            }

            const validationError = validateSharedSessionPayload(body);
            if (validationError) {
              sendJson(res, 400, { error: validationError });
              return;
            }
            const projected = projectSharedSessionPayload(body);
            if (!projected) {
              sendJson(res, 400, {
                error: "Shared session could not be projected safely",
              });
              return;
            }

            const projectedSize = Buffer.byteLength(
              JSON.stringify(projected),
              "utf8",
            );
            if (projectedSize > SHARE_MAX_BYTES) {
              sendJson(res, 413, { error: "Shared session is too large" });
              return;
            }

            let id = compactDevShareId();
            for (
              let attempt = 0;
              attempt < 4 && devShareStore.has(id);
              attempt++
            ) {
              id = compactDevShareId();
            }

            const shared = {
              ...projected,
              id,
            };
            devShareStore.set(id, shared);
            sendJson(res, 200, { id });
          } catch (error) {
            sendJson(res, 400, {
              error:
                error instanceof Error
                  ? error.message
                  : "Invalid shared session payload",
            });
          }
          return;
        }

        if (pathname.startsWith("/api/share/")) {
          if (req.method !== "GET") {
            sendJson(res, 405, { error: "Method not allowed" });
            return;
          }

          const id = decodeURIComponent(
            pathname.replace(/^\/api\/share\//, ""),
          );
          if (!isValidShareId(id)) {
            sendJson(res, 400, { error: "Invalid shared session id" });
            return;
          }

          const shared = devShareStore.get(id);
          if (!shared) {
            sendJson(res, 404, { error: "Shared session not found" });
            return;
          }

          sendJson(res, 200, shared);
          return;
        }

        if (req.url === "/api/agent-runtime/config") {
          const mode = agentRuntimeMode();
          const projectRoot = env("KEATING_WEB_PROJECT_ROOT");
          const localExecEnabled = Boolean(
            projectRoot &&
            (process.env.KEATING_WEB_LOCAL_EXEC === "1" ||
              process.env.KEATING_WEB_LOCAL_EXEC === "true"),
          );
          const body = JSON.stringify(
            buildAgentRuntimeConfig({
              mode,
              projectRoot,
              // Vite serves UI assets only; host execution is available through
              // the Nitro server started by `keating web`.
              localExecEnabled: mode === "host" ? false : localExecEnabled,
              remote:
                mode === "remote"
                  ? {
                      provider:
                        process.env.KEATING_WEB_REMOTE_PROVIDER ||
                        "microsandbox",
                      endpoint: process.env.KEATING_WEB_REMOTE_ENDPOINT || null,
                      region: process.env.KEATING_WEB_REMOTE_REGION || null,
                      snapshot: process.env.KEATING_WEB_REMOTE_SNAPSHOT || null,
                      cpu: process.env.KEATING_WEB_REMOTE_CPU || null,
                      memory: process.env.KEATING_WEB_REMOTE_MEMORY || null,
                      disk: process.env.KEATING_WEB_REMOTE_DISK || null,
                    }
                  : null,
              cloudEndpoint: env("KEATING_WEB_CLOUD_ENDPOINT"),
            }),
          );
          res.setHeader("content-type", "application/json");
          res.end(body);
          return;
        }

        if (req.url?.startsWith("/api/agent-runtime/remote")) {
          const mode = agentRuntimeMode();
          const targetBase = agentRuntimeTargetBase(mode);
          if (!targetBase) {
            res.statusCode =
              mode === "browser-only" || mode === "host" ? 403 : 503;
            res.setHeader("content-type", "application/json");
            res.end(
              JSON.stringify({
                error:
                  mode === "browser-only" || mode === "host"
                    ? `Remote agent runtime is disabled in ${mode} mode.`
                    : "Remote agent runtime endpoint is not configured.",
              }),
            );
            return;
          }

          const proxyPath = req.url.replace(
            /^\/api\/agent-runtime\/remote\/?/,
            "",
          );
          const targetUrl = new URL(
            `${targetBase.replace(/\/$/, "")}/api/agent-runtime/${proxyPath}`,
          );
          const forbiddenHeaders = ["origin", "host", "referer"];
          const outHeaders: Record<string, string> = {};
          for (const [key, value] of Object.entries(req.headers)) {
            if (value && !forbiddenHeaders.includes(key.toLowerCase())) {
              outHeaders[key] = Array.isArray(value) ? value.join(", ") : value;
            }
          }
          outHeaders.host = targetUrl.host;
          outHeaders["x-keating-agent-runtime-mode"] = mode;

          const chunks: Buffer[] = [];
          req.on("data", (chunk: Buffer) => chunks.push(chunk));
          req.on("end", () => {
            const body = Buffer.concat(chunks);
            const isHttps = targetUrl.protocol === "https:";
            const lib = isHttps ? https : http;
            const proxyReq = lib.request(
              {
                hostname: targetUrl.hostname,
                port: targetUrl.port || (isHttps ? 443 : 80),
                path: targetUrl.pathname + targetUrl.search,
                method: req.method,
                headers: outHeaders,
              },
              (proxyRes) => {
                const resHeaders = { ...proxyRes.headers } as Record<
                  string,
                  string
                >;
                delete resHeaders["transfer-encoding"];
                res.writeHead(proxyRes.statusCode!, resHeaders);
                proxyRes.pipe(res);
              },
            );
            proxyReq.on("error", (err) => {
              console.error(
                "[agent-runtime-proxy] request error:",
                err.message,
              );
              if (!res.headersSent) {
                res.statusCode = 502;
                res.end("Agent runtime proxy error: " + err.message);
              }
            });
            proxyReq.write(body);
            proxyReq.end();
          });
          return;
        }

        if (!req.url?.startsWith("/api/chat-proxy")) {
          // Any other /api/* request is not handled above by the Vite dev
          // server. In production these are Nitro handlers; in dev most do not
          // exist. The default next() would let Vite serve the SPA index.html,
          // so the browser receives HTML for an API call and then fails with a
          // confusing "unexpected token '<' in JSON" (or silently corrupts a
          // JSON.parse). This is the same silent dev/prod parity gap that hid
          // the /api/share failure. Return an explicit 404 JSON so unhandled
          // dev endpoints fail legibly and match fetch() error handling.
          if (pathname.startsWith("/api/")) {
            sendJson(res, 404, {
              error: `No Vite dev handler for ${pathname}. Start the full app with \`devenv tasks run keating:web\` so Vite can reach the Nitro API.`,
            });
            return;
          }
          return next();
        }

        const targetBaseUrl = req.headers["x-target-url"] as string;
        if (!targetBaseUrl) {
          res.statusCode = 400;
          res.end("Missing x-target-url header");
          return;
        }

        let targetUrl: URL;
        try {
          const proxyPath = req.url.replace(/^\/api\/chat-proxy\/?/, "");
          targetUrl = new URL(
            buildValidatedProxyUrl(targetBaseUrl, proxyPath, {
              allowHttp: true,
              allowLocal: true,
            }),
          );
        } catch (error) {
          res.statusCode = 400;
          res.end(
            error instanceof Error
              ? error.message
              : "Invalid x-target-url header",
          );
          return;
        }

        const proxyPath = req.url.replace(/^\/api\/chat-proxy\/?/, "");

        const forbiddenHeaders = [
          "x-stainless-os",
          "x-stainless-lang",
          "x-stainless-package-version",
          "x-stainless-runtime",
          "x-stainless-runtime-version",
          "x-stainless-arch",
          "x-stainless-os-version",
          "origin",
          "host",
          "referer",
          "x-target-url",
        ];

        const outHeaders: Record<string, string> = {};
        for (const [key, value] of Object.entries(req.headers)) {
          if (value && !forbiddenHeaders.includes(key.toLowerCase())) {
            outHeaders[key] = Array.isArray(value) ? value.join(", ") : value;
          }
        }
        outHeaders["host"] = targetUrl.host;

        const hasAuth = "authorization" in outHeaders;
        const hasApiKey = "x-api-key" in outHeaders;
        console.log(
          `[chat-proxy] ${req.method} ${proxyPath} -> ${targetUrl.hostname} (auth=${hasAuth}, xApiKey=${hasApiKey})`,
        );

        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const body = Buffer.concat(chunks);
          const isHttps = targetUrl.protocol === "https:";
          const lib = isHttps ? https : http;
          const proxyReq = lib.request(
            {
              hostname: targetUrl.hostname,
              port: targetUrl.port || (isHttps ? 443 : 80),
              path: targetUrl.pathname + targetUrl.search,
              method: req.method,
              headers: outHeaders,
            },
            (proxyRes) => {
              const resHeaders = { ...proxyRes.headers } as Record<
                string,
                string
              >;
              delete resHeaders["transfer-encoding"];
              res.writeHead(proxyRes.statusCode!, resHeaders);
              proxyRes.pipe(res);
            },
          );
          proxyReq.on("error", (err) => {
            console.error("[chat-proxy] request error:", err.message);
            if (!res.headersSent) {
              res.statusCode = 502;
              res.end("Proxy error: " + err.message);
            }
          });
          proxyReq.write(body);
          proxyReq.end();
        });
      });
    },
  };
}

import pkg from "./package.json";

const posthogPersonalApiKey = env("POSTHOG_API_KEY");
const posthogProjectId = env("POSTHOG_PROJECT_ID");
const devApiOrigin = env("KEATING_WEB_DEV_API_ORIGIN");
const posthogSourceMapPlugins: Plugin[] =
  posthogPersonalApiKey && posthogProjectId
    ? [
        posthog({
          personalApiKey: posthogPersonalApiKey,
          projectId: posthogProjectId,
          host: env("POSTHOG_HOST") ?? undefined,
          sourcemaps: {
            enabled: true,
            releaseName: "keating-web",
            releaseVersion: pkg.version,
            deleteAfterUpload: true,
          },
        }) as Plugin,
      ]
    : [];

// Opt-in bundle analysis: `ANALYZE=1 vite build` emits dist/stats.html.
const analyzePlugins: Plugin[] = process.env.ANALYZE
  ? [
      visualizer({
        filename: "dist/stats.html",
        gzipSize: true,
        brotliSize: true,
        template: "treemap",
      }) as Plugin,
    ]
  : [];

export default defineConfig({
  define: {
    "import.meta.env.APP_VERSION": JSON.stringify(pkg.version),
    "import.meta.env.KEATING_WEB_BUILD_TARGET": JSON.stringify(webBuildTarget()),
  },
  root: ".",
  publicDir: webBuildTarget() === "app" ? false : "public",
  plugins: [
    applicationPublicAssetsPlugin(),
    {
      name: "verify-nodepod-lazy-loading",
      apply: "build",
      writeBundle(_options, bundle) {
        const html = bundle["index.html"];
        if (html?.type !== "asset") return;
        // Start from the scripts and preloads in the emitted app shell.
        const startup = new Set(Array.from(String(html.source).matchAll(
          /(?:src|href)="\/(assets\/[^"]+\.js)"/g,
        ), (match) => match[1]));
        if (!startup.size) this.error("Could not identify the production startup chunks in index.html.");
        for (const file of startup) {
          const chunk = bundle[file];
          if (chunk?.type !== "chunk") continue;
          if (chunk.moduleIds.some((id) => id.includes("/@scelar/nodepod/"))) {
            this.error(`index.html eagerly loads Nodepod through ${file}.`);
          }
          for (const dependency of chunk.imports) startup.add(dependency);
        }
      },
    },
    flueBrowserRuntime(),
    react(),
    popmelt({ projectRoot: resolve(__dirname, "..") }),
    nodepod(),
    chatProxyPlugin(),
    ...analyzePlugins,
    ...posthogSourceMapPlugins,
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon-bot.png", "apple-touch-icon-lockup.png"],
      manifest: {
        name: "Keating",
        short_name: "Keating",
        description: "An AI tutor that asks before it explains. For topics, codebases and papers.",
        theme_color: "#f4f1ea",
        background_color: "#f4f1ea",
        display: "standalone",
        orientation: "portrait",
        scope: "/",
        start_url: "/",
        icons: [
          {
            src: "pwa-lockup-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "pwa-lockup-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "pwa-lockup-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // Site and app upgrades must never reuse the other target's SPA shell.
        // Workbox removes obsolete precaches; downloaded model caches remain.
        cacheId: `keating-${webBuildTarget()}`,
        // Install the app shell, not every tutorial, poster, and source artwork.
        // Images are cached on demand below; visiting chat should not download
        // tens of megabytes of unrelated PNGs in the background.
        globPatterns: ["assets/**/*.{js,mjs,cjs,css,woff2,woff,svg,png,webp,avif}", "index.html", "registerSW.js", "favicon.svg", "pwa-*.png"],
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
        // One root worker owns both offline assets and NodePod previews.
        // Registering /sw.js and /__sw__.js at the same scope replaces each
        // worker with the other during startup. Load NodePod's fetch listener
        // first so its virtual requests are handled before Workbox routes.
        // Do not navigate live tabs on activation: that interrupts first-load
        // initialization, pending sign-in callbacks, and unsaved composers.
        importScripts: ["__sw__.js"],
        // The illustrated cooling model loads when the learner makes a prediction.
        globIgnores: ["**/__sw__.js", "**/sw-update-reload.js", "**/cooling-sketch-*.js"],
        // Let the navigation route below handle `/` instead of matching it to
        // the precached index.html before Workbox considers runtime routes.
        directoryIndex: null,
        navigateFallback: null,
        // Both parts of the source workspace must fit the offline cache budget.
        maximumFileSizeToCacheInBytes: 6_500_000,
        runtimeCaching: [
          {
            // Online reloads must load the deployed page and its current
            // hashed bundles. Retain the precached app shell for offline use.
            // Server-rendered shares, reports, auth and NodePod are separate paths.
            urlPattern: ({ request, url, sameOrigin }) => sameOrigin && request.mode === "navigate"
              && !/^\/(?:s|api|assets|reports|__preview__|__virtual__|oauth|notorganic)(?:\/|$)/.test(url.pathname)
              && !/\.pdf$/i.test(url.pathname),
            handler: "NetworkOnly",
            options: { precacheFallback: { fallbackURL: "/index.html" } },
          },
          {
            // Explicit Julia installation saves both local runtime assets.
            // Keep this before generic asset rules so a first offline preview
            // uses that installation cache, including the module worker.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\/assets\/ort-wasm-.*\.(?:wasm|mjs)$/i.test(url.pathname),
            handler: "CacheFirst",
            options: {
              cacheName: "keating-julia-runtime-v1",
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin &&
              /^\/(?:brand|tutorial|avatars|posters|downloads|tapes|textures|landing|games)\/.*\.(?:avif|webp|png|jpe?g|svg)$/i.test(url.pathname),
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "image-cache",
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            // A sound that has played once still plays when a card is graded offline.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/sounds\/.*\.mp3$/i.test(url.pathname),
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "sound-cache",
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            // Content-hashed build assets: filename changes on every build, so
            // CacheFirst is safe and gives offline support for chunks that were
            // too large to precache.
            urlPattern: /\/assets\/.*\.(?:m?js|css|woff2?|ttf)$/i,
            handler: "CacheFirst",
            options: {
              cacheName: "asset-cache",
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
              },
            },
          },
          {
            // Web fonts (e.g. KaTeX fonts loaded at runtime from package paths).
            urlPattern: /\.(?:woff2?|ttf|otf|eot)$/i,
            handler: "CacheFirst",
            options: {
              cacheName: "font-cache",
              expiration: {
                maxEntries: 60,
                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
              },
            },
          },
          {
            urlPattern: /\.(?:wasm|onnx)$/i,
            handler: "CacheFirst",
            options: {
              cacheName: "wasm-cache",
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 30, // 30 days
              },
            },
          },
          {
            // Julia owns a verified chunk cache. Do not duplicate its large
            // external weights in one unverified Workbox cache entry.
            urlPattern: /^https:\/\/huggingface\.co\/(?!SupersonicLabs\/Julia-1-ONNX\/resolve\/).*/i,
            handler: "CacheFirst",
            options: {
              cacheName: "model-cache",
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 60 * 60 * 24 * 30, // 30 days
              },
            },
          },
        ],
      },
    }),
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsDir: "assets",
    sourcemap: posthogSourceMapPlugins.length > 0 ? "hidden" : false,
    chunkSizeWarningLimit: 5000,
    reportCompressedSize: false,
    ssr: false,
    rollupOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Claim the shared helper before any vendor group collects its dependencies.
            { name: "vite-preload-helper", test: /vite\/preload-helper\.js$/, priority: 10 },
            { name: "nodepod-boot-core", test: /\/nodepod-boot-core\.json$/ },
            { name: "nodepod-wasm", test: /node_modules\/@scelar\/nodepod/ },
            { name: "syntax-highlighter", test: /node_modules\/(?:react-syntax-highlighter|refractor|prismjs)/ },
            { name: "remotion", test: /node_modules\/@remotion/ },
            { name: "cytoscape", test: /node_modules\/cytoscape/ },
            { name: "pdf", test: /node_modules\/(?:@react-pdf|pdf-lib)/ },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
      // Shared sources live outside web/, so resolve their tokenizer from
      // this package's install even when the repository root has no modules.
      "@huggingface/tokenizers": resolve(__dirname, "node_modules/@huggingface/tokenizers/dist/tokenizers.mjs"),
      ...(webBuildTarget() === "app" ? { "./pages/Landing": resolve(__dirname, "src/app-landing-placeholder.tsx") } : {}),
    },
  },
  optimizeDeps: {
    // Discover the lab workers' packages before a learner's first run. A late
    // optimizer reload would discard the running snippet and its editor state.
    // The document reader's worker is in the same position: a reload would drop the file being read.
    include: ["unkernel/web", "wabt", "yaml", "@llamaindex/liteparse-wasm"],
    exclude: ["@huggingface/transformers", "@keating/learner-contracts", "nix-eval"],
  },
  server: {
    port: 3000,
    fs: {
      // Allow importing the shared, dependency-free fine-tune parser that
      // lives at the repo root (one level above this web package).
      allow: [".."],
    },
    proxy: {
      ...(devApiOrigin
        ? {
            "/api/": {
              target: devApiOrigin,
              // Preserve the browser-facing origin for Nitro's CSRF checks.
              changeOrigin: false,
              ws: true,
            },
          }
        : {}),
      "/ingest/static": {
        target: "https://us-assets.i.posthog.com",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ingest/, ""),
        bypass: filterAnalyticsRequest,
        configure: filterAnalyticsResponse,
      },
      "/ingest/array": {
        target: "https://us-assets.i.posthog.com",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ingest/, ""),
        bypass: filterAnalyticsRequest,
        configure: filterAnalyticsResponse,
      },
      "/ingest": {
        target: "https://us.i.posthog.com",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ingest/, ""),
        bypass: filterAnalyticsRequest,
        configure: filterAnalyticsResponse,
      },
    },
    watch: {
      ignored: [
        "**/.bun-install/**",
        "**/.bun-tmp/**",
        "**/dist/**",
        "**/.output/**",
      ],
    },
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Access-Control-Allow-Origin": "*",
    },
  },
  base: "/",
});
