import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import cors from 'cors';
import { createStateStore } from './data/state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;
const FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist');
const WORKER_PATH = path.resolve(__dirname, './db-worker.js');
const QUERY_TIMEOUT_MS = 2000;
const STATE_DB_PATH = path.resolve(__dirname, '../data/state.db');
const DRAFT_DEBOUNCE_MS = 2000;
const DEFAULT_SQL = 'SELECT * FROM users;'

const FRAME_YJS = 0x01;
const FRAME_JSON = 0x02;

// Authoritative Y.Doc on the server
const serverDoc = new Y.Doc();
const sqlText = serverDoc.getText('sql');
sqlText.insert(0, 'SELECT * FROM users;');

// initialze WAL backed state store 
const stateStore = createStateStore(STATE_DB_PATH);
const savedDraft = stateStore.getDraft('default');
if (savedDraft) {
    if (savedDraft.yjs_update && savedDraft.yjs_update.length > 0) {
        Y.applyUpdate(serverDoc, new Uint8Array(savedDraft.yjs_update), 'state-hydration');
    } else {
        sqlText.insert(0, savedDraft.content);
    }
}
else {
    sqlText.insert(0, DEFAULT_SQL);
}

let draftDebounceTimer = null;

function persistDraftNow(updatedBy = 'server-debounce') {
    if (draftDebounceTimer) { // clears timer 2
        clearTimeout(draftDebounceTimer);
        draftDebounceTimer = null;
    }

    stateStore.saveDraft({
        id: 'default',
        content: sqlText.toString(),
        yjsUpdate: Y.encodeStateAsUpdate(serverDoc),
        updatedBy,
        updatedAt: Date.now()
    });
}

function scheduleDebouncedDraftSave(updatedBy = 'yjs-update') {
    if (draftDebounceTimer) { // this prevents instant write after say 1 sec , clears  #timer 1
        clearTimeout(draftDebounceTimer);
    }
    draftDebounceTimer = setTimeout(() => {
        draftDebounceTimer = null;
        persistDraftNow(updatedBy);
    }, DRAFT_DEBOUNCE_MS);
}

function replaceServerDocSql(nextContent, origin = 'beacon-flush') {
    const current = sqlText.toString(); // to string is used to convert the YJS text string to JS text string.
    if (current === nextContent) return;

    serverDoc.transact(() => { // yjs transaction code since insert and delete should be one logical block.
        if (current.length > 0) {
            sqlText.delete(0, current.length);
        }
        if (nextContent.length > 0) {
            sqlText.insert(0, nextContent);
        }
    }, origin);
}



// Phase 3 & 4 concurrency state (in-memory on main thread)
let isQueryRunning = false;
let currentExecutionId = 0;
let nextRequestId = 0;

let dbWorker = null;
let activeJob = null; // { requestId, timerId, resolve, reject, timedOut }
const pendingMetaJobs = new Map(); // requestId -> { resolve, reject }

// note - When you spawn a Worker in Node.js (node:worker_threads), Node.js asks the operating system for a brand-new OS 
// thread and initializes a fresh V8 Isolate inside it: so main thread #1 (own mem and garbage collector) and worker thread #runs on 
// another core with seperate mem + garb. coll. 

function settleActiveJob(fn) {
    if (!activeJob) return;
    const current = activeJob;
    activeJob = null;
    if (current.timerId) {
        clearTimeout(current.timerId);
    }
    fn(current);
}

function spawnDbWorker() {
    const worker = new Worker(WORKER_PATH);

    worker.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return;

        if (activeJob && msg.requestId === activeJob.requestId && !activeJob.timedOut) {
            settleActiveJob((job) => job.resolve(msg));
            return;
        }

        if (msg.requestId && pendingMetaJobs.has(msg.requestId)) {
            const entry = pendingMetaJobs.get(msg.requestId);
            pendingMetaJobs.delete(msg.requestId);
            entry.resolve(msg);
        }
    });

    worker.on('error', (err) => {
        settleActiveJob((job) => {
            job.reject(err instanceof Error ? err : new Error('Worker error occurred.'));
        });
        for (const [, entry] of pendingMetaJobs) {
            entry.reject(err instanceof Error ? err : new Error('Worker error occurred.'));
        }
        pendingMetaJobs.clear();

        if (dbWorker === worker) {
            dbWorker = null;
            spawnDbWorker();
        }
    });

    worker.on('exit', (code) => {
        const wasActive = Boolean(activeJob);
        const timedOut = Boolean(activeJob?.timedOut);

        if (wasActive && !timedOut) {
            settleActiveJob((job) => {
                job.reject(new Error(`SQLite worker exited unexpectedly with code ${code}.`));
            });
        }

        for (const [, entry] of pendingMetaJobs) {
            entry.reject(new Error(`SQLite worker exited with code ${code}.`));
        }
        pendingMetaJobs.clear();

        if (dbWorker === worker) {
            dbWorker = null;
            // Respawn whenever terminated on timeout or unexpected exit
            if (timedOut || code !== 0) {
                spawnDbWorker();
            }
        }
    });

    dbWorker = worker;
    return worker;
}

function getWorker() {
    return dbWorker || spawnDbWorker();
}

function dispatchTimedWorkerJob(type, payload = {}, timeoutMs = QUERY_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        const worker = getWorker();
        const requestId = ++nextRequestId;

        const timerId = setTimeout(() => {
            if (!activeJob || activeJob.requestId !== requestId) return;
            activeJob.timedOut = true;
            const targetWorker = dbWorker;
            dbWorker = null;

            settleActiveJob(() => {
                reject(
                    Object.assign(new Error(`Query exceeded ${timeoutMs}ms timeout and was terminated.`), {
                        code: 'QUERY_TIMEOUT',
                        durationMs: timeoutMs
                    })
                );
            });

            if (targetWorker) {
                targetWorker.terminate().catch(() => { });
            }
            spawnDbWorker();
        }, timeoutMs);

        activeJob = {
            requestId,
            timerId,
            resolve,
            reject,
            timedOut: false
        };

        worker.postMessage({ type, requestId, ...payload });
    });
}

function dispatchMetaWorkerJob(type, payload = {}) {
    return new Promise((resolve, reject) => {
        const worker = getWorker();
        const requestId = ++nextRequestId;
        pendingMetaJobs.set(requestId, { resolve, reject });
        worker.postMessage({ type, requestId, ...payload });
    });
}

async function fetchSchemaFromWorker() {
    const res = await dispatchMetaWorkerJob('SCHEMA');
    if (!res.ok) {
        throw new Error(res.error || 'Failed to load schema from worker.');
    }
    return res.tables;
}

spawnDbWorker();

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

app.use(express.json());
app.use(express.text({ type: ['text/plain', 'application/octet-stream'] }));

app.use(cors({
    origin: "http:localhost:5173"
}))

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

serverDoc.on('update', (update, origin) => {
    if (origin !== 'state-hydration') {
        scheduleDebouncedDraftSave(String(origin || 'serverDoc'));
    }
    if (origin === 'ws-client') return;
    broadcastBinary(encodeYjsFrame(update));
});

wss.on('connection', (ws) => {
    ws.send(encodeYjsFrame(Y.encodeStateAsUpdate(serverDoc)));

    ws.on('message', async (rawData) => {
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
                    const authoritativeSql = serverDoc.getText('sql').toString() || '';
                    const workerMsg = await dispatchTimedWorkerJob('EXEC', { sql: authoritativeSql });
                    const outcome = workerMsg.outcome;

                    if (!outcome?.ok) {
                        const errMsg = outcome?.error || 'Query execution failed.';
                        const durationMs = outcome?.durationMs ?? 0;
                        stateStore.recordExecution({
                            executionId,
                            operation: 'QUERY',
                            sqlText: authoritativeSql,
                            status: 'error',
                            durationMs,
                            userCode,
                            errorMessage: errMsg
                        });

                        broadcastJson({
                            type: 'QUERY_ERROR',
                            executionId,
                            error: outcome?.error || 'Query execution failed.',
                            durationMs: outcome?.durationMs ?? 0,
                            userCode: msg.userCode || null
                        });
                        return;
                    }

                    stateStore.recordExecution({
                        executionId,
                        operation: 'QUERY',
                        sqlText: authoritativeSql,
                        status: 'ok',
                        durationMs: outcome.durationMs,
                        userCode
                    });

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

                    if (outcome.mode === 'write' && Array.isArray(workerMsg.schema)) {
                        broadcastJson({
                            type: 'SCHEMA_UPDATED',
                            executionId,
                            tables: workerMsg.schema
                        });
                    }
                } catch (err) {

                    const errMsg = err instanceof Error ? err.message : 'Worker execution failed.';
                    const durationMs = err?.durationMs ?? QUERY_TIMEOUT_MS;
                    const status = err?.code === 'QUERY_TIMEOUT' ? 'timeout' : 'error';

                    stateStore.recordExecution({
                        executionId,
                        operation: 'QUERY',
                        sqlText: authoritativeSql,
                        status,
                        durationMs,
                        userCode,
                        errorMessage: errMsg
                    });
                    broadcastJson({
                        type: 'QUERY_ERROR',
                        executionId,
                        error: err instanceof Error ? err.message : 'Worker execution failed.',
                        durationMs: err?.durationMs ?? QUERY_TIMEOUT_MS,
                        userCode: msg.userCode || null
                    });
                } finally {
                    isQueryRunning = false;
                    broadcastJson({
                        type: 'STATUS_UNLOCKED',
                        executionId
                    });
                }
                return;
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

                try {
                    const workerMsg = await dispatchTimedWorkerJob('RESET');
                    if (!workerMsg.ok) {
                        const errMsg = workerMsg.error || 'Database reset failed.';

                        stateStore.recordExecution({
                            executionId,
                            operation: 'RESET',
                            sqlText: 'RESET_DB',
                            status: 'error',
                            durationMs: workerMsg.durationMs ?? 0,
                            userCode,
                            errorMessage: errMsg
                        });


                        broadcastJson({
                            type: 'QUERY_ERROR',
                            executionId,
                            error: workerMsg.error || 'Database reset failed.',
                            durationMs: workerMsg.durationMs ?? 0
                        });
                        return;
                    }


                    stateStore.recordExecution({
                        executionId,
                        operation: 'RESET',
                        sqlText: 'RESET_DB',
                        status: 'ok',
                        durationMs: workerMsg.durationMs,
                        userCode
                    });

                    broadcastJson({
                        type: 'RESET_RESULT',
                        executionId,
                        tables: workerMsg.tables,
                        durationMs: workerMsg.durationMs
                    });

                    if (Array.isArray(workerMsg.schema)) {
                        broadcastJson({
                            type: 'SCHEMA_UPDATED',
                            executionId,
                            tables: workerMsg.schema
                        });
                    }
                } catch (err) {
                    const errMsg = err instanceof Error ? err.message : 'Database reset failed.';
                    const durationMs = err?.durationMs ?? QUERY_TIMEOUT_MS;
                    stateStore.recordExecution({
                        executionId,
                        operation: 'RESET',
                        sqlText: 'RESET_DB',
                        status: err?.code === 'QUERY_TIMEOUT' ? 'timeout' : 'error',
                        durationMs,
                        userCode,
                        errorMessage: errMsg
                    });
                    broadcastJson({
                        type: 'QUERY_ERROR',
                        executionId,
                        error: err instanceof Error ? err.message : 'Database reset failed.',
                        durationMs: err?.durationMs ?? QUERY_TIMEOUT_MS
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
    });
});

app.post('/api/flush-draft', (req, res) => {
    let content = null;
    let updatedBy = 'beacon';

    if (typeof req.body === 'string') {
        try {
            const parsed = JSON.parse(req.body);
            if (parsed && typeof parsed.content === 'string') {
                content = parsed.content;
                updatedBy = parsed.userCode ? `beacon:${parsed.userCode}` : 'beacon';
            } else {
                content = req.body;
            }
        } catch {
            content = req.body;
        }
    } else if (Buffer.isBuffer(req.body)) {
        content = req.body.toString('utf8');
    } else if (req.body && typeof req.body.content === 'string') {
        content = req.body.content;
        updatedBy = req.body.userCode ? `beacon:${req.body.userCode}` : 'beacon';
    }

    if (content !== null) {
        replaceServerDocSql(content, 'beacon-flush');
    }

    persistDraftNow(updatedBy);
    return res.status(204).end();
});

app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'sql-scratchpad-backend' });
});

app.get('/api/schema', async (_req, res) => {
    try {
        const tables = await fetchSchemaFromWorker();
        return res.json({ tables });
    } catch (err) {
        return res.status(500).json({
            error: err instanceof Error ? err.message : 'Failed to load schema and table data.'
        });
    }
});

app.post('/api/query', async (req, res) => {
    const sql = typeof req.body?.sql === 'string' ? req.body.sql : '';
    if (isQueryRunning) {
        return res.status(409).json({ error: 'Another query or reset is already running.' });
    }

    isQueryRunning = true;
    const executionId = ++currentExecutionId;
    broadcastJson({ type: 'STATUS_LOCKED', executionId, operation: 'QUERY' });

    try {
        const workerMsg = await dispatchTimedWorkerJob('EXEC', { sql });
        const outcome = workerMsg.outcome;
        if (!outcome?.ok) {
            broadcastJson({
                type: 'QUERY_ERROR',
                executionId,
                error: outcome?.error || 'Query failed.',
                durationMs: outcome?.durationMs ?? 0
            });
            return res
                .status(400)
                .json({ error: outcome?.error || 'Query failed.', durationMs: outcome?.durationMs ?? 0 });
        }

        broadcastJson({
            type: 'QUERY_RESULT',
            executionId,
            ...outcome
        });

        if (outcome.mode === 'write' && Array.isArray(workerMsg.schema)) {
            broadcastJson({ type: 'SCHEMA_UPDATED', executionId, tables: workerMsg.schema });
        }

        return res.json(outcome);
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Worker execution failed.';
        broadcastJson({
            type: 'QUERY_ERROR',
            executionId,
            error: message,
            durationMs: err?.durationMs ?? QUERY_TIMEOUT_MS
        });
        return res.status(err?.code === 'QUERY_TIMEOUT' ? 408 : 500).json({ error: message });
    } finally {
        isQueryRunning = false;
        broadcastJson({ type: 'STATUS_UNLOCKED', executionId });
    }
});

app.post('/api/reset', async (_req, res) => {
    if (isQueryRunning) {
        return res.status(409).json({ error: 'Another query or reset is already running.' });
    }

    isQueryRunning = true;
    const executionId = ++currentExecutionId;
    broadcastJson({ type: 'STATUS_LOCKED', executionId, operation: 'RESET' });

    try {
        const workerMsg = await dispatchTimedWorkerJob('RESET');
        if (!workerMsg.ok) {
            return res.status(500).json({ error: workerMsg.error || 'Database reset failed.' });
        }
        if (Array.isArray(workerMsg.schema)) {
            broadcastJson({ type: 'SCHEMA_UPDATED', executionId, tables: workerMsg.schema });
        }
        return res.json({
            status: 'reset',
            tables: workerMsg.tables,
            durationMs: workerMsg.durationMs
        });
    } catch (err) {
        return res
            .status(500)
            .json({ error: err instanceof Error ? err.message : 'Database reset failed.' });
    } finally {
        isQueryRunning = false;
        broadcastJson({ type: 'STATUS_UNLOCKED', executionId });
    }
});

if (fs.existsSync(FRONTEND_DIST)) {
    app.use(express.static(FRONTEND_DIST));
    app.get(/.*/, (_req, res) => {
        res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
    });
}

server.listen(PORT, () => {
    console.log(`HTTP & WS server listening on http://localhost:${PORT}`);
});
