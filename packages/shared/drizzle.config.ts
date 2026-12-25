import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  // Point at compiled ESM output because drizzle-kit v0.31's TS loader
  // does not resolve NodeNext `.js` relative imports in TypeScript source.
  schema: './dist/db/schema.js',
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://ackwell:ackwell_dev@localhost:5432/ackwell',
  },
  strict: true,
  verbose: true,
});
