import Fastify from 'fastify';
import { desc } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './db.js';
import { notes } from './schema.js';

const createNote = z.object({ title: z.string().trim().min(1).max(120), body: z.string().max(2000).default('') });

export function buildApp() {
  const app = Fastify();

  app.get('/health', async () => ({ ok: true }));

  app.get('/api/notes', async () => db.select().from(notes).orderBy(desc(notes.createdAt), desc(notes.id)));

  app.post('/api/notes', async (req, reply) => {
    const parsed = createNote.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid note', issues: parsed.error.issues });
    const [row] = await db.insert(notes).values(parsed.data).returning();
    return reply.code(201).send(row);
  });

  return app;
}
