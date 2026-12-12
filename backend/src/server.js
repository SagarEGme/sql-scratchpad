import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { resetDatabase, seedDatabase } from './seed.js';
import cors from 'cors';
import fs from 'node:fs'
import * as Y from 'yjs';
import { WebSocket, WebSocketServer } from 'ws';
import http from 'node:http'

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;
const FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist');

const sandboxDb = new Database(':memory:')
seedDatabase(sandboxDb);

const FRAME_YJS = 0x01;
const FRAME_JSON = 0x02;

// authorative y.doc on the server
const serverDoc = new Y.Doc();
const sqlText = serverDoc.getText('sql');
sqlText.insert(0, 'SELECT * FROM users;')

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' })

// Parse JSON and plain/text beacon payloads for upcoming endpoints
app.use(express.json());
app.use(cors({
    origin: 'http://localhost:5173'
}));
app.use(express.text({ type: ['text/plain', 'application/octet-stream'] }));

function encodeYjsFrame(updateUint8Array) {
    const payload = Buffer.from(updateUint8Array);
    const frame = Buffer.allocUnsafe(1 + payload.length);
    frame[0] = FRAME_YJS;
    payload.copy(frame, 1);
    return frame;
}

function encodeJsonFrame(obj) {
    const jsonBuf = Buffer.from(JSON.stringify(obj), 'utf8');
    const frame = Buffer.allocUnsafe(1 + jsonBuf.length);
    frame[0] = FRAME_JSON;
    jsonBuf.copy(frame, 1);
    return frame;
}

function broadcastBinary(frame, excludeWs = null) {
    for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN && client !== excludeWs) {
            client.send(frame);
        }
    }
}

function broadcastJson(obj) {
    const frame = encodeJsonFrame(obj);
    for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
            client.send(frame);
        }
    }
}

function executeSqlOnServer(rawSql) {
    console.log("rawsql", rawSql)
    const sql = typeof rawSql === 'string' ? rawSql.trim() : '';
    if (!sql) {
        return { ok: false, error: 'SQL query cannot be empty.', durationMs: 0 };
    }

    const startedAt = performance.now();
    try {
        const stmt = sandboxDb.prepare(sql);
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

// Broadcast incremental serverDoc updates (e.g., future server-side edits) to peers
serverDoc.on('update', (update, origin) => {
    if (origin === 'ws-client') return;
    broadcastBinary(encodeYjsFrame(update));
});

wss.on('connection', (ws) => {
    ws.send(encodeYjsFrame(Y.encodeStateAsUpdate(serverDoc)));

    ws.on('message', (rawData) => {
        const buf = Buffer.isBuffer(rawData)
            ? rawData
            : Array.isArray(rawData)
                ? Buffer.concat(rawData)
                : Buffer.from(rawData);

        if (buf.length < 2) return;

        const frameType = buf[0];
        const payload = buf.subarray(1);

        if (frameType === FRAME_YJS) {
            const update = new Uint8Array(payload);
            Y.applyUpdate(serverDoc, update, 'ws-client');
            broadcastBinary(encodeYjsFrame(update), ws);
            return;
        }

        if (frameType === FRAME_JSON) {
            let msg;
            let isQueryRunning = false;
            let currentExecutionId = 0;

            try {
                msg = JSON.parse(payload.toString('utf8'));
            } catch {
                ws.send(encodeJsonFrame({ type: 'QUERY_ERROR', error: 'Invalid JSON control frame.' }));
                return;
            }

            if (msg?.type === 'RUN_REQUEST') {
                if (isQueryRunning) {
                    ws.send(
                        encodeJsonFrame({
                            type: 'ERROR_BUSY',
                            activeExecutionId: currentExecutionId,
                            error: 'Another query or reset is already running.'
                        })
                    );
                    return;
                }

                isQueryRunning = true;
                const executionId = ++currentExecutionId;

                broadcastJson({
                    type: 'STATUS_LOCKED',
                    executionId,
                    operation: 'QUERY',
                    userCode: msg.userCode || null
                });

                try {
                    // Read authoritative SQL directly from serverDoc, not from client payload
                    const authoritativeSql = serverDoc.getText('sql').toString();
                    const outcome = executeSqlOnServer(authoritativeSql);

                    if (!outcome.ok) {
                        broadcastJson({
                            type: 'QUERY_ERROR',
                            executionId,
                            error: outcome.error,
                            durationMs: outcome.durationMs,
                            userCode: msg.userCode || null
                        });
                        return;
                    }

                    broadcastJson({
                        type: 'QUERY_RESULT',
                        executionId,
                        mode: outcome.mode,
                        rows: outcome.rows,
                        rowCount: outcome.rowCount,
                        changes: outcome.changes,
                        lastInsertRowid: outcome.lastInsertRowid,
                        durationMs: outcome.durationMs,
                        userCode: msg.userCode || null
                    });

                    if (outcome.mode === 'write') {
                        broadcastJson({
                            type: 'SCHEMA_UPDATED',
                            executionId,
                            tables: getSchemaSnapshot()
                        });
                    }
                } finally {
                    isQueryRunning = false;
                    broadcastJson({
                        type: 'STATUS_UNLOCKED',
                        executionId
                    })
                    return;
                }
            }

            if (msg?.type === 'RESET_REQUEST') {
                if (isQueryRunning) {
                    ws.send(
                        encodeJsonFrame({
                            type: 'ERROR_BUSY',
                            activeExecutionId: currentExecutionId,
                            error: 'Another query or reset is already running.'
                        })
                    );
                    return;
                }

                isQueryRunning = true;
                const executionId = ++currentExecutionId;

                broadcastJson({
                    type: 'STATUS_LOCKED',
                    executionId,
                    operation: 'RESET',
                    userCode: msg.userCode || null
                });

                const startedAt = performance.now();
                try {
                    resetDatabase(sandboxDb);
                    const durationMs = Number((performance.now() - startedAt).toFixed(2));
                    broadcastJson({
                        type: 'RESET_RESULT',
                        executionId,
                        tables: ['users', 'orders', 'products'],
                        durationMs
                    });
                    broadcastJson({
                        type: 'SCHEMA_UPDATED',
                        executionId,
                        tables: getSchemaSnapshot()
                    });
                } catch (err) {
                    broadcastJson({
                        type: 'QUERY_ERROR',
                        executionId,
                        error: err instanceof Error ? err.message : 'Database reset failed.',
                        durationMs: Number((performance.now() - startedAt).toFixed(2))
                    });
                } finally {
                    isQueryRunning = false;
                    broadcastJson({
                        type: 'STATUS_UNLOCKED',
                        executionId
                    });
                }
            }
        }
    })
})









// Health check endpoint
app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'sql-scratchpad-backend' });
});

app.post('/api/query', (req, res) => {
    const sql = typeof req.body?.sql === 'string' ? req.body.sql.trim() : '';

    if (!sql) {
        return res.status(400).json({ error: 'SQL query cannot be empty.' });
    }

    const outcome = executeSqlOnServer(sql);
    if (!outcome.ok) {
        return res.status(400).json({ error: outcome.error, durationMs: outcome.durationMs });
    }
    return res.json(outcome);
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

function getSchemaSnapshot() {
    const tableRows = sandboxDb
        .prepare(
            `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name ASC`
        )
        .all();

    return tableRows.map(({ name }) => {
        const quoted = quoteIdentifier(name);
        const columns = sandboxDb.prepare(`PRAGMA table_info(${quoted})`).all();
        const rows = sandboxDb.prepare(`SELECT * FROM ${quoted}`).all();
        return { name, columns, rows, rowCount: rows.length };
    });
}

app.get('/api/schema', (_req, res) => {
    try {
        return res.json({ tables: getSchemaSnapshot() });
    } catch (error) {
        console.log("ee", error)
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

server.listen(PORT, () => {
    console.log(`Server listening on http://localhost:${PORT}`);
});
