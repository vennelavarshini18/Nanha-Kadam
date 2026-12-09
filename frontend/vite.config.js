import { defineConfig } from "vite";
import { loadEnv } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, projectRoot, "");
  if (command === "build" && process.env.RENDER === "true") {
    const api = URL.canParse(env.VITE_API_BASE_URL) && new URL(env.VITE_API_BASE_URL);
    if (!api || api.protocol !== "https:" || api.pathname !== "/" || api.search || api.hash || api.username || api.password) {
      throw new Error("On Render, set VITE_API_BASE_URL to the API service's HTTPS origin.");
    }
  }
  return {
    envDir: projectRoot,
    server: {
      proxy: {
        "/api": {
          target: env.VITE_API_TARGET || "http://127.0.0.1:8000",
          changeOrigin: true,
        },
      },
    },
    preview: {
      proxy: {
        "/api": {
          target: env.VITE_API_TARGET || "http://127.0.0.1:8000",
          changeOrigin: true,
        },
      },
    },
    define: {
      "import.meta.env.SCHEMA_VERSION": JSON.stringify(env.SCHEMA_VERSION || "0.1.0"),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["favicon.svg"],
        manifest: {
          name: "नन्हा कदम (Nanha Kadam)",
          short_name: "नन्हा कदम",
          lang: "hi",
          display: "standalone",
          theme_color: "#5E3A73",
          background_color: "#FDF8F3",
          start_url: "/",
          icons: [
            {
              src: "favicon.svg",
              sizes: "any",
              type: "image/svg+xml",
              purpose: "any",
            },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,svg,woff2,json,jpg,png,ogg}"],
          globIgnores: ["api/**/*"],
          navigateFallbackDenylist: [/^\/api(?:[/?]|$)/],
          runtimeCaching: ["GET", "POST"].map((method) => ({
            urlPattern: ({ url }) => /^\/api\/v1\/qa(?:\/|$)/.test(url.pathname),
            handler: "NetworkOnly",
            method,
          })),
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        },
      }),
    ],
  };
});
