import { mcp, readBody, sendJson, wrap } from './_lib.js';
export default wrap(async (req, res) => {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
  sendJson(res, 200, await mcp(await readBody(req)));
});
