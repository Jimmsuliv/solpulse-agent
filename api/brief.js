import { ensureFresh, sendJson, briefPayload, wrap } from './_lib.js';
export default wrap(async (req, res) => {
  sendJson(res, 200, briefPayload(await ensureFresh()));
});
