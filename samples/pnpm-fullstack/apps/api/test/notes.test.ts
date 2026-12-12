import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';

const app = buildApp();
beforeAll(async () => {
  await pool.query('TRUNCATE notes RESTART IDENTITY');
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('notes api', () => {
  it('reports health', async () => {
    const r = await app.inject({ method: 'GET', url: '/health' });
    expect(r.json()).toEqual({ ok: true });
  });

  it('creates and lists notes, newest first', async () => {
    await app.inject({ method: 'POST', url: '/api/notes', payload: { title: 'First' } });
    const created = await app.inject({ method: 'POST', url: '/api/notes', payload: { title: 'Second', body: 'text' } });
    expect(created.statusCode).toBe(201);
    const list = await app.inject({ method: 'GET', url: '/api/notes' });
    expect(list.json().map((n: { title: string }) => n.title)).toEqual(['Second', 'First']);
  });

  it('rejects an empty title', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/notes', payload: { title: '  ' } });
    expect(r.statusCode).toBe(400);
  });
});
