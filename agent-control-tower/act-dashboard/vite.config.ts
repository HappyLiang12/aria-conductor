import path from 'path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const backendPort = process.env.VITE_BACKEND_PORT || '8080';
const frontendPort = parseInt(process.env.VITE_PORT || '5173', 10);
const frontendHost = process.env.VITE_HOST || '127.0.0.1';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    host: frontendHost,
    port: frontendPort,
    proxy: {
      // Use 127.0.0.1 (not localhost) so the proxy targets IPv4 — Node may resolve
      // 'localhost' to the IPv6 loopback ::1, which the backend (IPv4) does not bind.
      '/api': `http://127.0.0.1:${backendPort}`,
      '/ws': { target: `ws://127.0.0.1:${backendPort}`, ws: true }
    }
  },
  // `vite preview` serves the built dist/ in CI E2E jobs; it needs its own proxy block
  preview: {
    host: frontendHost,
    port: frontendPort,
    proxy: {
      '/api': `http://127.0.0.1:${backendPort}`,
      '/ws': { target: `ws://127.0.0.1:${backendPort}`, ws: true }
    }
  }
});
