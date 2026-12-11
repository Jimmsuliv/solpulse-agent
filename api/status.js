import { ensureFresh, sendJson, thresholds, wrap } from './_lib.js';
export default wrap(async (req, res) => {
  const latest = await ensureFresh();
  sendJson(res, 200, { ...latest, thresholds });
});
