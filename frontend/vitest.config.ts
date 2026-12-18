import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { lingui } from "@lingui/vite-plugin";
import { configDefaults, defineConfig } from "vitest/config";

const srcDir = fileURLToPath(new URL("./src", import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    // As in vite.config.ts. src/test/setup.ts activates the real English
    // catalog, so tests see the same text people do.
    lingui({ macroTransform: true, failOnCompileError: true }),
  ],
  resolve: {
    alias: {
      "@": srcDir,
      // vite-plugin-pwa's virtual module only exists at build/dev time;
      // point it at a stub so registerServiceWorker.test.ts can vi.mock it.
      "virtual:pwa-register": fileURLToPath(
        new URL("./src/test/stubs/virtualPwaRegister.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    // Keep the browser-like test suite within predictable resource limits on
    // developer machines, and allow async UI tests time to settle under load.
    maxWorkers: 4,
    testTimeout: 12_000,
    // Playwright specs are also named `*.spec.ts`, which Vitest's default
    // include would happily match and then fail to run. `e2e/` belongs to
    // Playwright; `src/**/*.test.ts(x)` belongs here.
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});
