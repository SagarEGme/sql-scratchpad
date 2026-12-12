import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');

const app = express();

// Parse JSON and plain/text beacon payloads for upcoming endpoints
app.use(express.json());
app.use(express.text({ type: ['text/plain', 'application/octet-stream'] }));

// Serve vanilla frontend assets
app.use(express.static(FRONTEND_DIR));

// Health check endpoint
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'sql-scratchpad-backend' });
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
