import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const coverageThresholds = process.env.FIRESTORE_EMULATOR_HOST
  ? { lines: 72, functions: 81, branches: 58, statements: 71 }
  : { lines: 58, functions: 56, branches: 51, statements: 58 };

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'firestore.rules.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['server/**/*.ts', 'src/shared/**/*.ts'],
      thresholds: coverageThresholds,
    },
  },
});
