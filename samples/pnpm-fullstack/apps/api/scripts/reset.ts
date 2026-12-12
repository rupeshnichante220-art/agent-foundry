import { pool } from '../src/db.js';

// Drops and recreates the tables, then loads sample data. Run with: pnpm db:reset
await pool.query('DROP TABLE IF EXISTS notes');
await pool.query(`CREATE TABLE notes (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
)`);
await pool.query(`INSERT INTO notes (title, body) VALUES
  ('Welcome', 'This is the first note.'),
  ('Shopping list', 'Milk, eggs, bread')`);
await pool.end();
console.log('database reset: 2 sample notes');
