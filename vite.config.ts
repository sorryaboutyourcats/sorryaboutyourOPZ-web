import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [cloudflare()],
  server: {
    port: 5173,
    host: true,
  },
});
