import { defineConfig } from 'vite';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    {
      name: "packaged-renderer-policy",
      apply: "build",
      transformIndexHtml() {
        return [{
          tag: "meta",
          attrs: {
            "http-equiv": "Content-Security-Policy",
            content: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' file: data: blob:; media-src 'self' file: data: blob:; frame-src 'self' file: data: blob:; base-uri 'none'; form-action 'none'; connect-src 'none'",
          },
          injectTo: "head-prepend",
        }];
      },
    },
    electron([
      {
        // Main process entry file
        entry: 'electron/main.ts',
        onstart(options) {
          // Launch the Electron shell after Vite has compiled the main process.
          options.startup();
        },
        vite: {
          build: {
            sourcemap: true,
            outDir: 'dist-electron',
            rollupOptions: {
              // External dependencies that shouldn't be bundled
              external: [
                'electron', 
                'better-sqlite3', 
                'sharp',
                'electron-updater'
              ],
            },
          },
        },
      },
      {
        // Preload process entry file
        entry: 'electron/preload.ts',
        onstart(options) {
          // Notify the renderer process when development mode changes
          options.reload();
        },
        vite: {
          build: {
            sourcemap: true,
            outDir: 'dist-electron',
            rollupOptions: {
              output: {
                format: 'cjs',
                entryFileNames: 'preload.js',
              },
            },
          },
        },
      }
    ]),
    renderer(),
  ],
  resolve: {
    // Add support for importing CommonJS modules
    preserveSymlinks: true,
  },
  // Add optionally if you need aliasing
  // resolve: {
  //   alias: {
  //     '@': '/src',
  //   },
  // },
});