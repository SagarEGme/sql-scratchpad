const editor = document.getElementById('sql-editor');
const runBtn = document.getElementById('run-btn');
const resetBtn = document.getElementById('reset-btn');
const statusText = document.getElementById('status-text');
const outputContainer = document.getElementById('output-container');

function renderTable(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    outputContainer.innerHTML = '<p>No rows returned.</p>';
    return;
  }

  const columns = Object.keys(rows[0]);
  const thead = `<thead><tr>${columns.map((col) => `<th>${escapeHtml(col)}</th>`).join('')}</tr></thead>`;
  const tbody = `<tbody>${rows
    .map(
      (row) =>
        `<tr>${columns.map((col) => `<td>${escapeHtml(String(row[col] ?? ''))}</td>`).join('')}</tr>`
    )
    .join('')}</tbody>`;

  outputContainer.innerHTML = `<table>${thead}${tbody}</table>`;
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

runBtn.addEventListener('click', () => {
  statusText.textContent = `Ready to execute: ${editor.value.trim()}`;
});

resetBtn.addEventListener('click', () => {
  outputContainer.innerHTML = '';
  statusText.textContent = 'Reset requested (local placeholder)';
});
