import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { resetDatabase, seedDatabase } from './seed.js';
import cors from 'cors';
import fs from 'node:fs'

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;
const FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist');

const sandboxDb = new Database(':memory:')
seedDatabase(sandboxDb);

const app = express();

// Parse JSON and plain/text beacon payloads for upcoming endpoints
app.use(express.json());
app.use(cors({
    origin: 'http://localhost:5173'
}));
app.use(express.text({ type: ['text/plain', 'application/octet-stream'] }));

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

function quoteIdentifier(name) {
    return `"${String(name).replaceAll('"', '""')}"`;
}

app.get('/api/schema', (_req, res) => {
    try {
        const tableRows = sandboxDb.prepare(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name 
            NOT LIKE 'sqlite_%' ORDER BY name ASC`
        ).all();

        const tables = tableRows.map(({ name }) => {
            const quoted = quoteIdentifier(name);
            const columns = sandboxDb.prepare(`PRAGMA table_info(${quoted})`).all();
            const rows = sandboxDb.prepare(`SELECT * FROM ${quoted}`).all();
            console.log("rr",rows)
            return {
                name,
                columns,
                rows,
                rowCount: rows.length
            };
        });

        return res.json({ tables });
    } catch (error) {
        console.log("ee",error)
        return res.status(500).json({
            error: err instanceof Error ? err.message : 'Failed to load schema and table data.'
        });
    }
})

// Serve built React bundle in production when dist/ is present
if (fs.existsSync(FRONTEND_DIST)) {
    app.use(express.static(FRONTEND_DIST));
    app.get(/.*/, (_req, res) => {
        res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
    });
}

app.listen(PORT, () => {
    console.log(`Server listening on http://localhost:${PORT}`);
});
