import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// En local todo se sirve desde un mismo origen: Vite reenvía /v1 a FastAPI.
const proxy = { "/v1": process.env.STEMLAB_API_URL ?? "http://127.0.0.1:8000" };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy },
  preview: { proxy },
});
