import { defineConfig } from 'vite';

// The Express server (server/index.js) runs Vite as middleware in dev, so there's one port for everything.
export default defineConfig({
  build: { outDir: 'dist' },
});
