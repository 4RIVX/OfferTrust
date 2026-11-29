import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const coverageThresholds = process.env.FIRESTORE_EMULATOR_HOST
  ? { lines: 67, functions: 75, branches: 55, statements: 66 }
  : { lines: 54, functions: 53, branches: 47, statements: 54 };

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
