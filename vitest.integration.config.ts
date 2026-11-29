import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['tests/integration/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.tsx'],
    setupFiles: ['./tests/setup.ts'],
    clearMocks: true,
    restoreMocks: true,
    // Full click-by-click visit journeys in jsdom exceed the 5 s default when all files run in parallel.
    testTimeout: 20_000,
  },
});
