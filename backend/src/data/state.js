import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function createStateStore(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new Database(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS drafts (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      yjs_update BLOB,
      updated_by TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS execution_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      execution_id INTEGER NOT NULL,
      operation TEXT NOT NULL,
      sql_text TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms REAL,
      user_code TEXT,
      error_message TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  const getDraftStmt = db.prepare(
    'SELECT id, content, yjs_update, updated_by, updated_at FROM drafts WHERE id = ?'
  );

  const upsertDraftStmt = db.prepare(`
    INSERT INTO drafts (id, content, yjs_update, updated_by, updated_at)
    VALUES (@id, @content, @yjs_update, @updated_by, @updated_at)
    ON CONFLICT(id) DO UPDATE SET
      content = excluded.content,
      yjs_update = COALESCE(excluded.yjs_update, drafts.yjs_update),
      updated_by = COALESCE(excluded.updated_by, drafts.updated_by),
      updated_at = excluded.updated_at
  `);

  const insertHistoryStmt = db.prepare(`
    INSERT INTO execution_history (
      execution_id,
      operation,
      sql_text,
      status,
      duration_ms,
      user_code,
      error_message,
      created_at
    ) VALUES (
      @execution_id,
      @operation,
      @sql_text,
      @status,
      @duration_ms,
      @user_code,
      @error_message,
      @created_at
    )
  `);

  function getDraft(id = 'default') {
    return getDraftStmt.get(id) || null;
  }

  function saveDraft({
    id = 'default',
    content,
    yjsUpdate = null,
    updatedBy = null,
    updatedAt = Date.now()
  }) {
    upsertDraftStmt.run({
      id,
      content: String(content ?? ''),
      yjs_update: yjsUpdate ? Buffer.from(yjsUpdate) : null,
      updated_by: updatedBy,
      updated_at: updatedAt
    });
  }

  function recordExecution({
    executionId,
    operation,
    sqlText,
    status,
    durationMs = null,
    userCode = null,
    errorMessage = null,
    createdAt = Date.now()
  }) {
    insertHistoryStmt.run({
      execution_id: executionId,
      operation,
      sql_text: String(sqlText ?? ''),
      status,
      duration_ms: durationMs,
      user_code: userCode,
      error_message: errorMessage,
      created_at: createdAt
    });
  }

  function close() {
    db.close();
  }

  return {
    db,
    getDraft,
    saveDraft,
    recordExecution,
    close
  };
}
