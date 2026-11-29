import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const coverageThresholds = process.env.FIRESTORE_EMULATOR_HOST
  ? { lines: 73, functions: 83, branches: 60, statements: 73 }
  : { lines: 60, functions: 56, branches: 52, statements: 59 };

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
