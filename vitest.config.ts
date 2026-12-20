import { configDefaults, defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

// The specs that run against Spark (tests/generated_specs/spark/) need a Spark Connect server, which `npm run test:spark` starts
const spark = process.env.SPARK_SPECS !== undefined;

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    // er-diagram has its own tests (node:test, `npm test --prefix er-diagram`)
    exclude: [...configDefaults.exclude, 'er-diagram/**', ...(spark ? [] : ['tests/generated_specs/spark/**'])],
    // `npm run test:coverage`: the code of src/ that the tests reach (the generated finders and specs are what runs it, not what is measured)
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'json-summary', 'lcov', 'html'],
      reportsDirectory: 'coverage',
      // a floor: the run fails if the coverage of src/ falls below it (it was 92% to 97% when this was set)
      thresholds: { statements: 90, branches: 90, functions: 90, lines: 90 },
    },
    // the first query of a Spark session starts its work: it takes a while
    ...(spark ? { testTimeout: 120_000, hookTimeout: 180_000, fileParallelism: false } : {}),
  },
});
