import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

// 第三方库按用途各自成块。整份产物超过了 Vite 默认的 500 kB 提示线，
// 分开之后每块都在提示线以内，加载时还能并行。
// Tauri 接口和图标体量小，留在主包里；其余的第三方库是 Markdown 渲染、代码高亮和它们的依赖
function vendorChunk(id: string): string | undefined {
  const marker = "node_modules/";
  const at = id.lastIndexOf(marker);
  if (at < 0) return undefined;
  const name = id.slice(at + marker.length);
  if (/^(react|react-dom|scheduler)\//.test(name)) return "react";
  if (/^(@tauri-apps\/api|lucide-react)\//.test(name)) return undefined;
  return "vendor";
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  build: {
    rollupOptions: {
      output: {
        manualChunks: vendorChunk,
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,

    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
