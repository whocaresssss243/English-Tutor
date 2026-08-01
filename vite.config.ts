import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    // NOTE: there is deliberately no `define` for GEMINI_API_KEY here.
    //
    // It previously read:
    //     define: { 'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY) }
    //
    // Vite's `define` is a literal compile-time text substitution, so that put
    // the raw API key into the shipped browser bundle — readable by anyone who
    // opened devtools on the deployed site, and chargeable to this project's
    // billing account with no rate limit.
    //
    // The key is now only ever held by the Express server (see server.ts). The
    // browser asks /api/live-token for a short-lived, single-use, config-locked
    // ephemeral token. Do not reintroduce a define for any secret here.
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify — file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // No /api proxy is needed: `npm run dev` starts server.ts, which serves
      // the API routes and mounts Vite as middleware on the same origin.
    },
  };
});
