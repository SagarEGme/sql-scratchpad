import { useState } from 'react';
import { ResultsTable } from './components/ResultsTable';

export default function App() {
  const [sql, setSql] = useState('SELECT * FROM users;');
  const [isBusy, setIsBusy] = useState(false);
  const [statusText, setStatusText] = useState('Idle');
  const [result, setResult] = useState(null);

  async function handleRun() {
    const trimmed = sql.trim();
    if (!trimmed) {
      setResult({ type: 'error', message: 'Enter a SQL query before running.' });
      return;
    }

    setIsBusy(true);
    setStatusText('Executing query...');

    try {
      const response = await fetch('/api/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql: trimmed })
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

    try {
      const response = await fetch('/api/reset', { method: 'POST' });
      const data = await response.json();

      if (!response.ok) {
        setResult({ type: 'error', message: data.error || 'Reset failed.' });
        setStatusText('Reset failed');
        return;
      }

      setResult({ type: 'reset', tables: data.tables });
      setStatusText(`Reset complete in ${data.durationMs} ms`);
    } catch (err) {
      setResult({ type: 'error', message: err instanceof Error ? err.message : 'Network error.' });
      setStatusText('Reset failed');
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', margin: '24px auto', maxWidth: '960px', padding: '0 16px' }}>
      <h1>SQL Scratchpad</h1>
      <textarea
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        spellCheck={false}
        style={{ width: '100%', height: '160px', fontFamily: 'monospace', fontSize: '14px', padding: '10px' }}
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
    </main>
  );
}
