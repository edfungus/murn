import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Served from https://edfungus.github.io/murn/, so assets resolve under /murn/.
  base: '/murn/',
  // Build into docs/ so GitHub Pages can serve it straight from the main branch.
  build: { outDir: 'docs' },
  server: { port: 5180, open: true },
});
