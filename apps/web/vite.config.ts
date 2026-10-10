import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@printit/shared': resolve(__dirname, '../../packages/shared/src/index.ts'),
      'libsodium.mjs': resolve(__dirname, '../../node_modules/libsodium/dist/modules-esm/libsodium.mjs'),
      'libsodium-wrappers': resolve(__dirname, '../../node_modules/libsodium-wrappers/dist/modules/libsodium-wrappers.js'),
    },
  },
  server: {
    port: 3000,
  },
});
