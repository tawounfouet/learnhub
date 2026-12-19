import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    coverage: {
      provider: "v8",
      include: ["src/domain/**", "src/data/**", "src/lib/**"],
      // Code dépendant du navigateur réel (canvas, thème) : couvert par les tests Playwright.
      exclude: [
        "src/data/seed/**",
        "src/lib/image.ts",
        "src/lib/chart-theme.ts",
        "src/**/*.test.*",
        "src/domain/types.ts",
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        statements: 80,
        branches: 70,
        // R009 : le client HTTP réel ne peut plus disparaître derrière la couverture agrégée.
        "src/data/http/index.ts": { lines: 70, branches: 65 },
      },
    },
  },
  resolve: {
    alias: { "@": `${import.meta.dirname}/src` },
  },
});
