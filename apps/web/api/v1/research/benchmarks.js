const fs = require('node:fs');
const path = require('node:path');

module.exports = function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ detail: 'This deployment exposes read-only demo data.' });
  }

  try {
    const report = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'benchmark-results.json'), 'utf8'));
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    return res.status(200).json(report);
  } catch (_) {
    return res.status(404).json({ detail: 'Benchmark catalog is missing from this deployment.' });
  }
};

