import { ensureFresh, sendJson, historyPayload, wrap } from './_lib.js';
export default wrap(async (req, res) => {
  await ensureFresh(); // at least one real cycle, never an invented series
  const url = new URL(req.url, 'http://localhost');
  const n = Math.min(Number(url.searchParams.get('limit') || 50), 200);
  sendJson(res, 200, historyPayload(n));
});
