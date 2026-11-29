import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const coverageThresholds = process.env.FIRESTORE_EMULATOR_HOST
  ? { lines: 60, functions: 68, branches: 51, statements: 60 }
  : { lines: 47, functions: 46, branches: 44, statements: 47 };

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
