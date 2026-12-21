import { bindings, defineConfig } from "cf/config";

// Local-only UUID v4 shared by `cf dev --mode local` and `npm run db:migrate:local`.
// Production deploys omit `id` (or you can add your real D1 UUID) so Cloudflare matches/provisions `5echar-sync-db`.
const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000001";

export default defineConfig(({ mode }) => ({
  worker: {
    name: "5echar-sync",
    compatibilityDate: "2026-12-19",
    entrypoint: "src/worker.js",
    env: {
      ALLOWED_ORIGINS: bindings.text("https://nick-kraus.github.io,http://localhost:8000"),
      DB: bindings.d1({
        name: "5echar-sync-db",
        ...(mode === "local" ? { id: LOCAL_D1_ID } : {}),
      }),
    },
  },
}));
