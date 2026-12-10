const fs = require('node:fs');
const path = require('node:path');

function readBenchmarkReport() {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'benchmark-results.json'), 'utf8'));
  } catch (_) {
    return null;
  }
}

module.exports = function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ detail: 'This deployment exposes read-only demo data.' });
  }

  const segments = req.query.path;
  const queryRoute = Array.isArray(segments) ? segments.join('/') : String(segments || '');
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  const route = queryRoute || pathname.replace(/^\/api\/v1\/?/, '').replace(/\/+$/, '');
  res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');

  if (route === 'status') {
    return res.status(200).json({
      platform: 'AEGIS-X',
      phase: 'research-demo',
      components: { api: 'online', research_catalog: 'available', operational_store: 'not_configured' },
    });
  }

  if (route === 'telemetry/health') {
    return res.status(200).json({
      status: 'waiting_for_telemetry',
      storage: {
        stored_events: 0,
        active_devices: 0,
        metric_streams: 0,
        first_ingested_at: null,
        last_ingested_at: null,
      },
    });
  }

  if (route === 'alerts') return res.status(200).json({ alerts: [] });
  if (route === 'incidents') return res.status(200).json({ incidents: [] });
  if (route === 'cases') return res.status(200).json({ cases: [] });
  if (route === 'response/plans') return res.status(200).json({ plans: [] });

  if (route === 'research/benchmarks') {
    const report = readBenchmarkReport();
    if (report) return res.status(200).json(report);
    return res.status(404).json({ detail: 'Benchmark catalog is missing from this deployment.' });
  }

  return res.status(404).json({ detail: `No read-only demo endpoint for ${route || 'this path'}.` });
};

