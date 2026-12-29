import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRootEnvPath = path.resolve(currentDir, '../../.env');

// Load repository-root .env for local npm workspace commands without overriding
// variables already injected by Docker or the host process environment.
dotenv.config({ path: repoRootEnvPath, override: false });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env.NOTIFICATION_DATABASE_URL ?? '',
  },
});
