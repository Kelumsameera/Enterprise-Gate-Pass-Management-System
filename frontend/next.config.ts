import { resolve } from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: process.env.BUILD_STANDALONE ? 'standalone' : undefined,
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  poweredByHeader: false,
  // Pages carry no data, only code references; every record comes from the API. So a page once opened can be shown again without asking the web server.
  experimental: { staleTimes: { dynamic: 300 } },
  // The user guide shows the Markdown files of the documentation.
  turbopack: { root: resolve(import.meta.dirname, '..'), rules: { '*.md': { type: 'text' } } },
  outputFileTracingRoot: resolve(import.meta.dirname, '..'),
  // In production nginx sends /api to the backend directly; this rewrite serves development and simple installs.
  rewrites: async () => [{ source: '/api/:path*', destination: `${process.env.API_ORIGIN ?? 'http://127.0.0.1:4000'}/api/:path*` }],
};
export default config;
