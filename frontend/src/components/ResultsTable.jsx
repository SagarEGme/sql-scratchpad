export function ResultsTable({ result }) {
  if (!result) {
    return null;
  }

  if (result.type === 'error') {
    return (
      <p style={{ color: '#b91c1c' }}>
        <strong>Error:</strong> {result.message}
      </p>
    );
  }

  if (result.type === 'write') {
    return (
      <p>
        Write succeeded — <strong>changes:</strong> {result.changes},{' '}
        <strong>lastInsertRowid:</strong> {result.lastInsertRowid}
      </p>
    );
  }

  if (result.type === 'reset') {
    return <p>Sandbox reset ({result.tables.join(', ')} re-seeded).</p>;
  }

  const rows = result.rows || [];
  if (rows.length === 0) {
    return <p>No rows returned.</p>;
  }

  const columns = Object.keys(rows[0]);

  return (
    <table style={{ borderCollapse: 'collapse', width: '100%', marginTop: '12px', fontFamily: 'monospace' }}>
      <thead>
        <tr>
          {columns.map((col) => (
            <th key={col} style={{ border: '1px solid #ccc', padding: '6px 10px', textAlign: 'left' }}>
              {col}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, rowIndex) => (
          <tr key={rowIndex}>
            {columns.map((col) => (
              <td key={col} style={{ border: '1px solid #ccc', padding: '6px 10px' }}>
                {String(row[col] ?? '')}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
