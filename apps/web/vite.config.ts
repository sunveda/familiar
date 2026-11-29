/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/ingest-api': {
        target: 'http://127.0.0.1:' + (process.env.FAMILIAR_INGEST_PORT ?? '8002'),
        rewrite: (path) => path.replace(/^\/ingest-api(?=\/|$)/, ''),
      },
      '/api': {
        target: 'http://127.0.0.1:' + (process.env.REVIEW_API_PORT ?? '3000'),
        rewrite: (path) => path.replace(/^\/api(?=\/|$)/, ''),
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    css: false,
  },
});
