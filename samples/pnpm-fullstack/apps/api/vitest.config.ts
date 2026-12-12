import { defineConfig } from 'vitest/config';

// The API tests share one PostgreSQL database, so test files must not run at the same time.
export default defineConfig({ test: { fileParallelism: false } });
