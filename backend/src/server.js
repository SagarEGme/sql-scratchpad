import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { resetDatabase,seedDatabase } from './seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

const sandboxDb = new Database(':memory:')
seedDatabase(sandboxDb);

const app = express();

// Parse JSON and plain/text beacon payloads for upcoming endpoints
app.use(express.json());
app.use(express.text({ type: ['text/plain', 'application/octet-stream'] }));

// Serve vanilla frontend assets
app.use(express.static(FRONTEND_DIR));

// Health check endpoint
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'sql-scratchpad-backend' });
});

app.post('/api/query', (req, res) => {
  const sql = typeof req.body?.sql === 'string' ? req.body.sql.trim() : '';

  if (!sql) {
    return res.status(400).json({ error: 'SQL query cannot be empty.' });
  }

  const startedAt = performance.now();

  try {
    const stmt = sandboxDb.prepare(sql);

    if (stmt.reader) {
      const rows = stmt.all();
      return res.json({
        mode: 'read',
        rows,
        rowCount: rows.length,
        durationMs: Number((performance.now() - startedAt).toFixed(2))
      });
    }

    const info = stmt.run();
    return res.json({
      mode: 'write',
      changes: info.changes,
      lastInsertRowid: Number(info.lastInsertRowid),
      durationMs: Number((performance.now() - startedAt).toFixed(2))
    });
  } catch (err) {
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Query execution failed.',
      durationMs: Number((performance.now() - startedAt).toFixed(2))
    });
  }
});

app.post('/api/reset', (_req, res) => {
  const startedAt = performance.now();

  try {
    resetDatabase(sandboxDb);
    return res.json({
      status: 'reset',
      tables: ['users', 'orders', 'products'],
      durationMs: Number((performance.now() - startedAt).toFixed(2))
    });
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Database reset failed.'
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
