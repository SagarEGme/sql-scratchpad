import Database from 'better-sqlite3';
import { parentPort } from 'node:worker_threads';
import { resetDatabase, seedDatabase } from './seed.js';

if (!parentPort) {
  throw new Error('db-worker.js must be run as a worker thread.');
}

const db = new Database(':memory:');
seedDatabase(db);

function quoteIdentifier(name) {
  return `"${String(name).replaceAll('"', '""')}"`; // prevents sql inj. -> users";drop table => "users"";drop table"
}

function getSchemaSnapshot() {
  const tableRows = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name ASC`
    )
    .all();

  return tableRows.map(({ name }) => {
    const quoted = quoteIdentifier(name);
    const columns = db.prepare(`PRAGMA table_info(${quoted})`).all(); // Returns an array of column objects for that table (containing cid, name, type, notnull, dflt_value, and pk).
    const rows = db.prepare(`SELECT * FROM ${quoted}`).all();
    return { name, columns, rows, rowCount: rows.length };
  });
}

function runQuery(rawSql) {
  const sql = typeof rawSql === 'string' ? rawSql.trim() : '';
  if (!sql) {
    return { ok: false, error: 'SQL query cannot be empty.', durationMs: 0 };
  }

  const startedAt = performance.now();
  try {
    const stmt = db.prepare(sql);
    const durationMs = Number((performance.now() - startedAt).toFixed(2));

    if (stmt.reader) {
      const rows = stmt.all();
      return { ok: true, mode: 'read', rows, rowCount: rows.length, durationMs };
    }

    const info = stmt.run();
    return {
      ok: true,
      mode: 'write',
      changes: info.changes,
      lastInsertRowid: Number(info.lastInsertRowid),
      durationMs
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Query execution failed.',
      durationMs: Number((performance.now() - startedAt).toFixed(2))
    };
  }
}

// parentPort is the built-in communication channel (imported from node:worker_threads)
//  that allows a Worker Thread to receive messages from and send messages back to the main
//  thread that spawned it.

parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'INIT') {
    parentPort.postMessage({
      type: 'INIT_DONE',
      requestId: msg.requestId,
      tables: ['users', 'orders', 'products']
    });
    return;
  }

  if (msg.type === 'EXEC') {
    const outcome = runQuery(msg.sql);
    const schema = outcome.ok && outcome.mode === 'write' ? getSchemaSnapshot() : null;
    parentPort.postMessage({
      type: 'EXEC_DONE',
      requestId: msg.requestId,
      outcome,
      schema
    });
    return;
  }

  if (msg.type === 'RESET') {
    const startedAt = performance.now();
    try {
      resetDatabase(db);
      const durationMs = Number((performance.now() - startedAt).toFixed(2));
      parentPort.postMessage({
        type: 'RESET_DONE',
        requestId: msg.requestId,
        ok: true,
        tables: ['users', 'orders', 'products'],
        durationMs,
        schema: getSchemaSnapshot()
      });
    } catch (err) {
      parentPort.postMessage({
        type: 'RESET_DONE',
        requestId: msg.requestId,
        ok: false,
        error: err instanceof Error ? err.message : 'Database reset failed.',
        durationMs: Number((performance.now() - startedAt).toFixed(2))
      });
    }
    return;
  }

  if (msg.type === 'SCHEMA') {
    try {
      parentPort.postMessage({
        type: 'SCHEMA_DONE',
        requestId: msg.requestId,
        ok: true,
        tables: getSchemaSnapshot()
      });
    } catch (err) {
      parentPort.postMessage({
        type: 'SCHEMA_DONE',
        requestId: msg.requestId,
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to read schema.'
      });
    }
  }
});
