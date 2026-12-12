# Notes app

A small pnpm workspace used to rehearse the software factory: Fastify 5 + Drizzle ORM + Zod API, React 19 + Vite web app, PostgreSQL 17 in Docker.

```
pnpm install
pnpm db:up        # starts PostgreSQL in Docker
pnpm db:reset     # creates the tables and loads sample notes
pnpm test         # API tests need the database
pnpm dev          # API on :3001, web on :5173
```
