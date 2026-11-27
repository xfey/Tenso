import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const host = process.env.TUTTI_WEB_HOST ?? "127.0.0.1";
const port = Number(process.env.TUTTI_WEB_PORT ?? 4372);
const hostLocalTarget = `http://${process.env.TUTTI_HOST_ENDPOINT_HOST ?? "127.0.0.1"}:${
  process.env.TUTTI_HOST_ENDPOINT_PORT ?? 4371
}`;

export default defineConfig({
  plugins: [react()],
  build: {
    // Preserve the licenses of modules actually bundled into the Web client.
    license: { fileName: "THIRD-PARTY-LICENSES.md" },
  },
  server: {
    host,
    port,
    strictPort: true,
    proxy: {
      "/host-local": {
        target: hostLocalTarget,
      },
    },
  },
});
