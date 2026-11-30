import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: `npm run dev` serves the app on :5173 and proxies /api/* to the C#
// backend on :5080 (see ../backend/Program.cs), so the browser never needs
// to know the backend's port.
//
// Build: `npm run build` writes straight into ../backend/wwwroot, so
// `dotnet run` in backend/ can serve the built app and the API from the same
// origin — no separate static host needed for a "production" run.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:5080',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: '../backend/wwwroot',
    emptyOutDir: true,
  },
});
