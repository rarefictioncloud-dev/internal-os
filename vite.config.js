import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  // Priority: explicit env override > mode-based default
  //   npm run build                  -> "/"             (rareit.tech)
  //   vite build --mode github       -> "/internal-os/" (GitHub Pages)
  //   VITE_BASE_PATH=/foo/ vite build -> "/foo/"        (any custom case)
  let base =
    process.env.VITE_BASE_PATH ||
    (mode === "github" ? "/internal-os/" : "/");

  // Normalize: always start and end with a slash
  if (!base.startsWith("/")) base = "/" + base;
  if (!base.endsWith("/")) base = base + "/";

  return {
    base,
    plugins: [react(), tailwindcss()],
  };
});