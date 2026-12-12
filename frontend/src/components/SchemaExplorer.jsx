export function SchemaExplorer({ tables, isLoading, error, onRefresh }) {
  return (
    <section
      style={{
        marginTop: '24px',
        paddingTop: '16px',
        borderTop: '1px solid #ddd'
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: '18px' }}>Sandbox Tables, Columns & Data</h2>
        <button type="button" onClick={onRefresh} disabled={isLoading}>
          {isLoading ? 'Loading...' : 'Refresh Tables'}
        </button>
      </div>

      {error && (
        <p style={{ color: '#b91c1c' }}>
          <strong>Schema Error:</strong> {error}
        </p>
      )}

      {!isLoading && (!tables || tables.length === 0) && (
        <p style={{ color: '#555' }}>No user tables found in sandbox.db.</p>
      )}

      {(tables || []).map((table) => (
        <div
          key={table.name}
          style={{
            marginTop: '16px',
            padding: '12px',
            border: '1px solid #d4d4d8',
            borderRadius: '6px'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <h3 style={{ margin: 0, fontFamily: 'monospace' }}>{table.name}</h3>
            <span style={{ fontSize: '13px', color: '#555' }}>{table.rowCount} row(s)</span>
          </div>

          <div style={{ marginTop: '8px', fontSize: '13px' }}>
            <strong>Columns:</strong>{' '}
            {table.columns.map((col, idx) => (
              <span key={col.name} style={{ fontFamily: 'monospace' }}>
                {col.name} ({col.type || 'ANY'}
                {col.pk ? ', PK' : ''}
                {col.notnull ? ', NOT NULL' : ''})
                {idx < table.columns.length - 1 ? ', ' : ''}
              </span>
            ))}
          </div>

          {table.rows.length === 0 ? (
            <p style={{ marginTop: '10px', fontSize: '13px', color: '#666' }}>Table is empty.</p>
          ) : (
            <div style={{ overflowX: 'auto', marginTop: '10px' }}>
              <table
                style={{
                  borderCollapse: 'collapse',
                  width: '100%',
                  fontFamily: 'monospace',
                  fontSize: '13px'
                }}
              >
                <thead>
                  <tr>
                    {table.columns.map((col) => (
                      <th
                        key={col.name}
                        style={{
                          border: '1px solid #ccc',
                          padding: '6px 8px',
                          textAlign: 'left',
                          background: '#f8fafc'
                        }}
                      >
                        {col.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row, rowIdx) => (
                    <tr key={rowIdx}>
                      {table.columns.map((col) => (
                        <td key={col.name} style={{ border: '1px solid #ccc', padding: '6px 8px' }}>
                          {String(row[col.name] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
