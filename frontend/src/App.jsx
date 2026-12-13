import { useCallback, useEffect, useState } from 'react';
import { ResultsTable } from './components/ResultsTable';
import { SchemaExplorer } from './components/SchemaExplorer';
import { SignInModal } from './components/SignInModal';
import { useCollaborativeSql } from './hooks/useCollaborativeSql';
import { useRef } from 'react';

const API_URL = import.meta.env.VITE_API_URL;

export default function App() {
  const [isBusy, setIsBusy] = useState(false);
  const [activeExecutionId,setExecutionId] = useState(null);
  const [statusText, setStatusText] = useState('Idle');
  const [result, setResult] = useState(null);

  const [tables, setTables] = useState([]);
  const [isSchemaLoading, setIsSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState('');

  const [currentUser, setCurrentUser] = useState(null);
  const [isSignInOpen, setIsSignInOpen] = useState(false);

  const latestExecutionIdRef = useRef(0);

  const fetchSchema = useCallback(async () => {
    setIsSchemaLoading(true);
    setSchemaError('');

    try {
      const response = await fetch(`${API_URL}/api/schema`);
      const data = await response.json();
      if (!response.ok) {
        setSchemaError(data.error || 'Failed to fetch tables.');
        return;
      }
      setTables(data.tables || []);
    } catch (err) {
      setSchemaError(err instanceof Error ? err.message : 'Network error loading schema.');
    } finally {
      setIsSchemaLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSchema();
  }, [fetchSchema]);

  const handleServerEvent = useCallback((msg)=>{

    if(!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'STATUS_LOCKED') {
      const execId = Number(msg.executionId || 0);
      if (execId < latestExecutionIdRef.current) return;
      latestExecutionIdRef.current = execId;
      setActiveExecutionId(execId);
      setIsBusy(true);
      const actor = msg.userCode ? ` by ${msg.userCode}` : '';
      setStatusText(`Locked (#${execId}) — running ${msg.operation || 'QUERY'}${actor}...`);
      return;
    }

    if (msg.type === 'STATUS_UNLOCKED') {
      const execId = Number(msg.executionId || 0);
      if (execId < latestExecutionIdRef.current) return;
      setIsBusy(false);
      setActiveExecutionId(null);
      return;
    }

    if (msg.type === 'ERROR_BUSY') {
      setStatusText(`${msg.error || 'Server busy'} (active #${msg.activeExecutionId ?? '?'})`);
      return;
    }

    // For execution outcomes, enforce monotonic executionId ordering
    if (typeof msg.executionId === 'number') {
      if (msg.executionId < latestExecutionIdRef.current) {
        return;
      }
      latestExecutionIdRef.current = msg.executionId;
    }

    if(msg.type === 'QUERY_RESULT'){
      setIsBusy(false);
      if (msg.mode === 'read') {
        setResult({ type: 'read', rows: msg.rows });
        setStatusText(`Returned ${msg.rowCount} row(s) in ${msg.durationMs} ms`);
      } else {
        setResult({
          type: 'write',
          changes: msg.changes,
          lastInsertRowid: msg.lastInsertRowid
        });
        setStatusText(`Updated ${msg.changes} row(s) in ${msg.durationMs} ms`);
      }
      return;
    }

    if (msg.type === 'QUERY_ERROR') {
      setIsBusy(false);
      setResult({ type: 'error', message: msg.error || 'Query failed.' });
      setStatusText(`Error (${msg.durationMs ?? 0} ms)`);
      return;
    }

    if (msg.type === 'RESET_RESULT') {
      setIsBusy(false);
      setResult({ type: 'reset', tables: msg.tables });
      setStatusText(`Reset complete in ${msg.durationMs} ms`);
      return;
    }

    if (msg.type === 'SCHEMA_UPDATED' && Array.isArray(msg.tables)) {
      setTables(msg.tables);
    }
  },[])

  const {sql,wsStatus,textareaRef,handleSqlChange,sendControlMessage} = useCollaborativeSql({onServerEvent:handleServerEvent})
  async function handleRun() {
    const trimmed = sql.trim();
    if (!trimmed) {
      setResult({ type: 'error', message: 'Enter a SQL query before running.' });
      return;
    }

    setIsBusy(true);
    setStatusText('Executing query...');

    const sentViaWs = sendControlMessage({
      type:'RUN_REQUEST',
      userCode : currentUser?.userCode || null,
    })

    if(sentViaWs) {
      setStatusText('Sending RUN_REQUEST....');
      return
    };

    // HTTP fallback when WebSocket is disconnected
    setIsBusy(true);
    setStatusText('Executing query (HTTP fallback)...');

    try {
      const response = await fetch(`${API_URL}/api/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sql: trimmed,
          userCode: currentUser?.userCode || null
        })
      });
      const data = await response.json();

      if (!response.ok) {
        setResult({ type: 'error', message: data.error || 'Request failed.' });
        setStatusText(`Error (${data.durationMs ?? 0} ms)`);
        return;
      }

      if (data.mode === 'read') {
        setResult({ type: 'read', rows: data.rows });
        setStatusText(`Returned ${data.rowCount} row(s) in ${data.durationMs} ms`);
      } else {
        setResult({
          type: 'write',
          changes: data.changes,
          lastInsertRowid: data.lastInsertRowid
        });
        setStatusText(`Updated ${data.changes} row(s) in ${data.durationMs} ms`);
        await fetchSchema();
      }
    } catch (err) {
      setResult({ type: 'error', message: err instanceof Error ? err.message : 'Network error.' });
      setStatusText('Request failed');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleReset() {
    setIsBusy(true);
    setStatusText('Resetting sandbox...');

    const sentViaWs = sendControlMessage({ 
      type: 'RESET_REQUEST',
      userCode:currentUser?.userCode || null
     });
    if (sentViaWs) {
      setStatusText('Sending RESET_REQUEST...');
      return;
    };

    try {
      const response = await fetch(`${API_URL}/api/reset`, { method: 'POST' });
      const data = await response.json();

      if (!response.ok) {
        setResult({ type: 'error', message: data.error || 'Reset failed.' });
        setStatusText('Reset failed');
        return;
      }

      setResult({ type: 'reset', tables: data.tables });
      setStatusText(`Reset complete in ${data.durationMs} ms`);
      await fetchSchema();
    } catch (err) {
      setResult({ type: 'error', message: err instanceof Error ? err.message : 'Network error.' });
      setStatusText('Reset failed');
    } finally {
      setIsBusy(false);
    }
  }

  // tab-close beacon flush 
    const lastBeaconContentRef = useRef(null);

  useEffect(() => {
    function flushViaBeacon() {
      if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
        return;
      }
      if (lastBeaconContentRef.current === sql) {
        return;
      }
      lastBeaconContentRef.current = sql;

      const payload = JSON.stringify({
        content: sql,
        userCode: currentUser?.userCode || null
      });
      const blob = new Blob([payload], { type: 'application/json' });
      navigator.sendBeacon('/api/flush-draft', blob);
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        flushViaBeacon();
      }
    }

    function onPageHide() {
      flushViaBeacon();
    }

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [sql, currentUser]);


  return (
    <main
      style={{
        fontFamily: 'system-ui, sans-serif',
        margin: '24px auto',
        maxWidth: '960px',
        padding: '0 16px'
      }}
    >
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '12px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '12px' }}>
          <h1 style={{ margin: 0 }}>SQL Scratchpad</h1>
          <span style={{ fontSize: '12px', fontFamily: 'monospace' }}>WS: {wsStatus}</span>
          {activeExecutionId !== null && (
            <span style={{ fontSize: '12px', fontFamily: 'monospace', color: '#b45309' }}>
              Active Run: #{activeExecutionId}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '13px', fontFamily: 'monospace' }}>
            {currentUser
              ? `User: ${currentUser.userCode} (${currentUser.displayName})`
              : 'Guest (no user code)'}
          </span>
          <button type="button" onClick={() => setIsSignInOpen(true)}>
            {currentUser ? 'Switch User Code' : 'Sign In'}
          </button>
        </div>
      </header>

      <textarea
        ref={textareaRef}
        value={sql}
        onChange={(e) => handleSqlChange(e.target.value)}
        spellCheck={false}
        style={{
          width: '100%',
          height: '160px',
          fontFamily: 'monospace',
          fontSize: '14px',
          padding: '10px',
          boxSizing: 'border-box'
        }}
      />

      <div style={{ margin: '12px 0', display: 'flex', gap: '8px', alignItems: 'center' }}>
        <button type="button" onClick={handleRun} disabled={isBusy}>
          Run
        </button>
        <button type="button" onClick={handleReset} disabled={isBusy}>
          Reset DB
        </button>
        <span>{statusText}</span>
      </div>

      <ResultsTable result={result} />

      <SchemaExplorer
        tables={tables}
        isLoading={isSchemaLoading}
        error={schemaError}
        onRefresh={fetchSchema}
      />

      <SignInModal
        isOpen={isSignInOpen}
        currentUser={currentUser}
        onClose={() => setIsSignInOpen(false)}
        onSave={(user) => setCurrentUser(user)}
      />
    </main>
  );
}
