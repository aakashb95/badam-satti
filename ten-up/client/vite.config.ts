import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/ten-up/',
  plugins: [react()],
  server: {
    proxy: {
      '/ten-up/socket.io': { target: 'http://127.0.0.1:5300', ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
});
