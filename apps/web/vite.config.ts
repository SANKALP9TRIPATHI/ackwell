import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/auth': process.env.VITE_PROXY_AUTH ?? 'http://localhost:4001',
      '/.well-known': process.env.VITE_PROXY_AUTH ?? 'http://localhost:4001',
      '/v1': process.env.VITE_PROXY_API ?? 'http://localhost:4000',
      '/health': process.env.VITE_PROXY_API ?? 'http://localhost:4000',
      '/ready': process.env.VITE_PROXY_API ?? 'http://localhost:4000',
      '/docs.json': process.env.VITE_PROXY_API ?? 'http://localhost:4000',
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router'],
        },
      },
    },
  },
});
