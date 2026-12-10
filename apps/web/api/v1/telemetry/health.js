module.exports = function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ detail: 'This deployment exposes read-only demo data.' });
  }

  res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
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
};

