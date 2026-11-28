import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  // Vitest reads this block. jsdom = a fake browser DOM so React components can render in tests.
  test: {
    environment: 'jsdom',
  },
});
