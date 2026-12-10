(() => {
  'use strict';

  const API_BASE = '/api/v1';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = {
    activeTab: 'dashboard',
    incidents: [],
    cases: [],
    alerts: [],
    responsePlans: [],
    telemetry: null,
    platform: null,
    benchmarkReport: null,
    errors: {},
    refreshInFlight: false,
    responseLoadInFlight: false,
    graphIncidentId: null,
    graphModel: null,
    graphCanvas: null,
    graphObserver: null,
    graphSelectedNode: null,
    activeCaseId: null,
    activeIncidentId: null,
    pendingApproval: null,
    pendingExecution: null,
    pendingRollback: null,
    pollTimer: null,
  };

  const INCIDENT_TRANSITIONS = {
    open: ['investigating', 'contained', 'resolved', 'dismissed'],
    investigating: ['contained', 'resolved', 'dismissed'],
    contained: ['investigating', 'resolved'],
    resolved: [],
    dismissed: [],
  };

  async function request(path, options = {}) {
    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
    });
    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json') ? await response.json() : null;
    if (!response.ok) {
      const message = payload?.detail || payload?.message || `Request failed (${response.status})`;
      throw new Error(String(message));
    }
    return payload;
  }

  const get = (path) => request(path);
  const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
  const patch = (path, body) => request(path, { method: 'PATCH', body: JSON.stringify(body) });

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]);
  }

  function formatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? new Intl.NumberFormat().format(number) : '—';
  }

  function formatDate(value, includeTime = true) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat(undefined, includeTime
      ? { dateStyle: 'medium', timeStyle: 'short' }
      : { dateStyle: 'medium' }).format(date);
  }

  function titleCase(value) {
    return String(value || 'unknown').replace(/[_-]+/g, ' ').replace(/\b\w/g, (match) => match.toUpperCase());
  }

  function setMetric(id, value, status = 'ready', note = null) {
    const element = document.getElementById(id);
    if (!element) return;
    element.dataset.state = status;
    element.textContent = value;
    if (note) {
      const noteElement = document.getElementById(`${id}-note`);
      if (noteElement) noteElement.textContent = note;
    }
  }

  function setConnectionStatus(dataState, label) {
    const wrapper = $('#connectionStatus');
    if (!wrapper) return;
    wrapper.dataset.state = dataState;
    $('#connectionLabel').textContent = label;
  }

  function showToast(message, kind = 'info') {
    const region = $('#toastRegion');
    if (!region) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.dataset.kind = kind;
    toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    toast.textContent = message;
    region.append(toast);
    window.setTimeout(() => {
      toast.classList.add('is-leaving');
      window.setTimeout(() => toast.remove(), 180);
    }, 5200);
  }

  function tableMessage(colspan, message, kind = '') {
    return `<tr><td class="table-placeholder ${kind}" colspan="${colspan}">${escapeHtml(message)}</td></tr>`;
  }

  function badge(status, label = status) {
    const known = String(status || 'unknown').toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const variants = {
      critical: 'critical', high: 'critical', open: 'open', failed: 'failed',
      medium: 'medium', investigating: 'investigating', pending: 'pending',
      approved: 'approved', rejected: 'critical', expired: 'warning',
      success: 'success', completed: 'success', receiving: 'receiving',
      contained: 'contained', executing: 'executing', rolled_back: 'warning',
      resolved: 'success', dismissed: 'warning', low: 'success', normal: 'success',
    };
    return `<span class="badge badge-${variants[known] || 'info'}">${escapeHtml(titleCase(label))}</span>`;
  }

  async function refreshData() {
    if (state.refreshInFlight || document.visibilityState === 'hidden') return;
    state.refreshInFlight = true;
    const firstLoad = !state.platform && !state.telemetry && state.incidents.length === 0 && state.cases.length === 0;
    if (firstLoad) {
      setMetric('metric-events', 'Loading', 'loading');
      setMetric('metric-alerts', 'Loading', 'loading');
      setMetric('metric-incidents', 'Loading', 'loading');
      setMetric('metric-cases', 'Loading', 'loading');
    }

    const routes = {
      platform: '/status',
      telemetry: '/telemetry/health',
      alerts: '/alerts?limit=500',
      incidents: '/incidents?limit=200',
      cases: '/cases?limit=200',
    };
    const entries = Object.entries(routes);
    const results = await Promise.allSettled(entries.map(([, path]) => get(path)));
    state.errors = {};
    results.forEach((result, index) => {
      const key = entries[index][0];
      if (result.status === 'fulfilled') {
        if (key === 'platform') state.platform = result.value;
        if (key === 'telemetry') state.telemetry = result.value;
        if (key === 'alerts') state.alerts = Array.isArray(result.value?.alerts) ? result.value.alerts : [];
        if (key === 'incidents') state.incidents = Array.isArray(result.value?.incidents) ? result.value.incidents : [];
        if (key === 'cases') state.cases = Array.isArray(result.value?.cases) ? result.value.cases : [];
      } else {
        state.errors[key] = result.reason instanceof Error ? result.reason.message : 'Unable to load this data.';
      }
    });

    renderConnection();
    renderMetrics();
    renderTelemetry();
    renderAssetRows();
    renderIncidentsTable();
    renderCasesTable();
    renderRecentLists();
    renderResponseIncidentOptions();
    updateRefreshTime();

    if (!state.errors.incidents) {
      const candidate = state.incidents.find((incident) => !['resolved', 'dismissed'].includes(incident.status));
      if (candidate && (candidate.incident_id !== state.graphIncidentId || !state.graphModel)) {
        loadDashboardGraph(candidate.incident_id);
      } else if (!candidate) {
        renderGraphUnavailable('No open incidents are available to graph.');
      }
    } else {
      renderGraphUnavailable(`Unable to load incidents: ${state.errors.incidents}`);
    }

    if (state.activeTab === 'response') loadResponsePlans();
    state.refreshInFlight = false;
  }

  function renderConnection() {
    const coreReachable = Boolean(state.platform || state.telemetry);
    const anyErrors = Object.keys(state.errors).length > 0;
    if (!coreReachable) {
      setConnectionStatus(state.benchmarkReport ? 'loading' : 'error', state.benchmarkReport ? 'Research data loaded · API unavailable' : 'API unavailable');
      return;
    }
    if (anyErrors) {
      setConnectionStatus('loading', 'Partial API data');
      return;
    }
    setConnectionStatus('online', 'API connected');
  }

  function renderMetrics() {
    const storage = state.telemetry?.storage;
    if (state.errors.telemetry) setMetric('metric-events', 'Unavailable', 'error', state.errors.telemetry);
    else if (!storage || !Object.prototype.hasOwnProperty.call(storage, 'stored_events')) setMetric('metric-events', 'Not reported', 'missing');
    else setMetric('metric-events', formatNumber(storage.stored_events));

    if (state.errors.alerts) setMetric('metric-alerts', 'Unavailable', 'error', state.errors.alerts);
    else setMetric('metric-alerts', formatNumber(state.alerts.filter((alert) => !['resolved', 'dismissed'].includes(alert.status)).length));

    if (state.errors.incidents) setMetric('metric-incidents', 'Unavailable', 'error', state.errors.incidents);
    else setMetric('metric-incidents', formatNumber(state.incidents.filter((incident) => !['resolved', 'dismissed'].includes(incident.status)).length));

    if (state.errors.cases) setMetric('metric-cases', 'Unavailable', 'error', state.errors.cases);
    else setMetric('metric-cases', formatNumber(state.cases.filter((item) => !['closed', 'archived'].includes(item.status)).length));
  }

  function renderTelemetry() {
    const telemetry = state.telemetry;
    const storage = telemetry?.storage || {};
    const status = telemetry?.status;
    $('#telemetryState').textContent = state.errors.telemetry ? 'Unavailable' : titleCase(status || 'not reported');
    $('#lastObservation').textContent = state.errors.telemetry ? 'Unavailable' : formatDate(storage.last_ingested_at);
    $('#activeDevices').textContent = state.errors.telemetry ? 'Unavailable' : Object.hasOwn(storage, 'active_devices') ? formatNumber(storage.active_devices) : 'Not reported';
    $('#metricStreams').textContent = state.errors.telemetry ? 'Unavailable' : Object.hasOwn(storage, 'metric_streams') ? formatNumber(storage.metric_streams) : 'Not reported';
    $('#telemetryIndicator').dataset.state = state.errors.telemetry ? 'error' : status === 'receiving' ? 'receiving' : '';
  }

  function updateRefreshTime() {
    const label = $('#refreshTime');
    if (!label) return;
    const refreshed = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date());
    label.textContent = `Last refresh ${refreshed}`;
  }

  function renderAssetRows() {
    const tbody = $('#assetRows');
    if (state.errors.incidents) {
      tbody.innerHTML = tableMessage(3, `Incident context unavailable: ${state.errors.incidents}`);
      return;
    }
    const open = state.incidents.filter((incident) => !['resolved', 'dismissed'].includes(incident.status));
    const assets = new Map();
    open.forEach((incident) => (incident.affected_assets || []).forEach((asset) => {
      if (!assets.has(asset)) assets.set(asset, []);
      assets.get(asset).push(incident.incident_id);
    }));
    if (!assets.size) {
      tbody.innerHTML = tableMessage(3, 'No asset IDs are currently linked to open incidents.');
      return;
    }
    tbody.innerHTML = [...assets.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([asset, ids]) => `
      <tr><td><strong class="mono">${escapeHtml(asset)}</strong></td><td>${ids.map((id) => `<button class="citation-button" data-open-incident="${escapeHtml(id)}">${escapeHtml(id)}</button>`).join(', ')}</td><td>${badge('info', 'State not exposed by API')}</td></tr>
    `).join('');
  }

  function renderIncidentsTable() {
    const tbody = $('#incidents-tbody');
    if (!tbody) return;
    if (state.errors.incidents) {
      tbody.innerHTML = tableMessage(7, `Unable to load incidents: ${state.errors.incidents}`);
      return;
    }
    const query = ($('#incidentSearch')?.value || '').trim().toLowerCase();
    const filterStatus = $('#incidentStatusFilter')?.value || 'all';
    const filtered = state.incidents.filter((incident) => {
      const text = [incident.incident_id, incident.severity, incident.status, ...(incident.affected_assets || []), ...(incident.attack_families || [])].join(' ').toLowerCase();
      return (filterStatus === 'all' || incident.status === filterStatus) && (!query || text.includes(query));
    });
    if (!filtered.length) {
      tbody.innerHTML = tableMessage(7, state.incidents.length ? 'No incidents match these filters.' : 'No incident records are available.');
      return;
    }
    tbody.innerHTML = filtered.map((incident) => `
      <tr>
        <td><strong class="mono">${escapeHtml(incident.incident_id)}</strong><span class="cell-subtext">${escapeHtml(formatDate(incident.last_seen))}</span></td>
        <td>${badge(incident.severity, incident.severity)}</td>
        <td>${Number.isFinite(Number(incident.confidence)) ? `${(Number(incident.confidence) * 100).toFixed(0)}%` : '—'}<span class="cell-subtext">correlation confidence</span></td>
        <td>${(incident.affected_assets || []).map(escapeHtml).join(', ') || '—'}</td>
        <td>${escapeHtml(formatDate(incident.first_seen))}</td>
        <td>${badge(incident.status, incident.status)}</td>
        <td class="table-action"><button class="button button-secondary" type="button" data-open-incident="${escapeHtml(incident.incident_id)}">Investigate</button></td>
      </tr>`).join('');
  }

  function renderCasesTable() {
    const tbody = $('#cases-tbody');
    if (!tbody) return;
    if (state.errors.cases) {
      tbody.innerHTML = tableMessage(6, `Unable to load cases: ${state.errors.cases}`);
      return;
    }
    if (!state.cases.length) {
      tbody.innerHTML = tableMessage(6, 'No investigation cases have been created. Open an incident and create a case to begin a dossier.');
      return;
    }
    tbody.innerHTML = state.cases.map((item) => `
      <tr><td><strong class="mono">${escapeHtml(item.case_id)}</strong><span class="cell-subtext">${escapeHtml(item.title)}</span></td>
        <td><button class="citation-button" data-open-incident="${escapeHtml(item.incident_id)}">${escapeHtml(item.incident_id)}</button></td>
        <td>${escapeHtml(item.assignee || 'Unassigned')}</td><td>${badge(item.status, item.status)}</td>
        <td>${escapeHtml(formatDate(item.updated_at))}</td><td class="table-action"><button class="button button-secondary" type="button" data-open-case="${escapeHtml(item.case_id)}">Open dossier</button></td></tr>`).join('');
  }

  function renderRecentLists() {
    const incidentContainer = $('#recentIncidents');
    if (state.errors.incidents) incidentContainer.innerHTML = `<p class="inline-state">Unable to load incidents: ${escapeHtml(state.errors.incidents)}</p>`;
    else if (!state.incidents.length) incidentContainer.innerHTML = '<p class="inline-state">No incidents are available.</p>';
    else incidentContainer.innerHTML = state.incidents.slice(0, 5).map((incident) => `
      <div class="compact-row"><div><strong>${escapeHtml(incident.incident_id)}</strong><span>${escapeHtml(titleCase(incident.severity))} · ${escapeHtml((incident.affected_assets || []).join(', ') || 'No asset IDs')}</span></div><button type="button" data-open-incident="${escapeHtml(incident.incident_id)}">Inspect</button></div>`).join('');

    const caseContainer = $('#caseQueue');
    if (state.errors.cases) caseContainer.innerHTML = `<p class="inline-state">Unable to load cases: ${escapeHtml(state.errors.cases)}</p>`;
    else if (!state.cases.length) caseContainer.innerHTML = '<p class="inline-state">No investigation cases have been created.</p>';
    else caseContainer.innerHTML = state.cases.slice(0, 5).map((item) => `
      <div class="compact-row"><div><strong>${escapeHtml(item.case_id)}</strong><span>${escapeHtml(item.status)} · ${escapeHtml(item.title)}</span></div><button type="button" data-open-case="${escapeHtml(item.case_id)}">Open</button></div>`).join('');
  }

  function renderResponseIncidentOptions() {
    const select = $('#responseIncidentSelect');
    if (!select) return;
    const selected = select.value;
    const options = state.incidents.map((incident) => `<option value="${escapeHtml(incident.incident_id)}">${escapeHtml(incident.incident_id)} · ${escapeHtml(titleCase(incident.severity))} · ${escapeHtml(titleCase(incident.status))}</option>`).join('');
    select.innerHTML = `<option value="">Select an incident</option>${options}`;
    if (state.incidents.some((incident) => incident.incident_id === selected)) select.value = selected;
  }

  function setTab(tab) {
    const section = document.getElementById(`${tab}-view`);
    if (!section) return;
    state.activeTab = tab;
    $$('.view-section').forEach((view) => {
      const active = view === section;
      view.hidden = !active;
      view.classList.toggle('active', active);
    });
    $$('[data-tab]').forEach((link) => {
      const active = link.dataset.tab === tab;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    const mobileMenu = $('.mobile-navigation');
    if (mobileMenu) mobileMenu.open = false;
    history.replaceState(null, '', `#${tab}-view`);
    if (tab === 'response') loadResponsePlans();
    if (tab === 'incidents') renderIncidentsTable();
    if (tab === 'cases') renderCasesTable();
    const heading = $(`#${tab}-title`);
    heading?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  function renderGraphUnavailable(message) {
    state.graphModel = null;
    state.graphIncidentId = null;
    const stage = $('#graphStage');
    stage?.classList.remove('has-graph');
    $('#graphState').textContent = message;
    $('#graphDescription').textContent = 'Graph data is derived from persisted incident investigation evidence.';
    $('#graphNodeList').replaceChildren();
    $('#graphNodeTitle').textContent = 'No graph selected';
    $('#graphNodeDescription').textContent = 'When an incident has persisted graph evidence, its nodes and edges appear here.';
    drawGraph();
  }

  function graphFromInvestigation(investigation) {
    const evidence = investigation?.evidence?.evidence || [];
    const nodes = [];
    const nodeById = new Map();
    evidence.forEach((item) => {
      if (!['asset', 'alert'].includes(item.kind)) return;
      const payload = item.payload || {};
      const id = String(item.evidence_id || '');
      const label = payload.label || payload.asset_id || id;
      const node = { id, label: String(label), kind: item.kind, payload, evidenceId: id };
      nodes.push(node);
      nodeById.set(id, node);
    });
    const edges = evidence.filter((item) => item.kind === 'graph_edge').map((item) => ({
      id: item.evidence_id,
      source: String(item.payload?.source_id || ''),
      target: String(item.payload?.target_id || ''),
      type: String(item.payload?.edge_type || 'related'),
      confidence: Number(item.payload?.confidence),
    })).filter((edge) => nodeById.has(edge.source) && nodeById.has(edge.target));
    nodes.sort((left, right) => left.kind.localeCompare(right.kind) || left.label.localeCompare(right.label));
    return { nodes, edges, nodeById, evidence };
  }

  async function loadDashboardGraph(incidentId) {
    state.graphIncidentId = incidentId;
    $('#graphDescription').textContent = `Loading persisted investigation graph for ${incidentId}.`;
    $('#graphState').textContent = 'Loading persisted graph evidence';
    $('#graphStage').classList.remove('has-graph');
    try {
      const investigation = await get(`/incidents/${encodeURIComponent(incidentId)}/investigation`);
      const graph = graphFromInvestigation(investigation);
      if (!graph.nodes.length) {
        renderGraphUnavailable(`No graph nodes are available for incident ${incidentId}.`);
        return;
      }
      state.graphIncidentId = incidentId;
      state.graphModel = graph;
      $('#graphDescription').textContent = `Graph evidence for ${incidentId}. Edges are drawn from the persisted analysis artifact.`;
      $('#graphStage').classList.add('has-graph');
      renderGraphNodeList();
      selectGraphNode(graph.nodes[0]);
      drawGraph();
    } catch (error) {
      renderGraphUnavailable(error.message.includes('not available')
        ? `Investigation graph not yet available for ${incidentId}.`
        : `Unable to load graph: ${error.message}`);
      state.graphIncidentId = incidentId;
    }
  }

  function graphLayout(width, height) {
    const nodes = state.graphModel?.nodes || [];
    const columns = Math.max(1, Math.ceil(Math.sqrt(nodes.length * 1.45)));
    const rows = Math.max(1, Math.ceil(nodes.length / columns));
    const points = new Map();
    nodes.forEach((node, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      points.set(node.id, {
        x: width * ((column + 1) / (columns + 1)),
        y: height * ((row + 1) / (rows + 1)),
        radius: 11,
      });
    });
    return points;
  }

  function drawGraph() {
    const canvas = $('#attackGraphCanvas');
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = rect.width;
    const height = rect.height;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    const model = state.graphModel;
    if (!model?.nodes.length) return;
    const positions = graphLayout(width, height);
    canvas._nodePositions = positions;
    const styles = getComputedStyle(document.documentElement);
    const edgeColors = {
      observed_on: styles.getPropertyValue('--status-info').trim(),
      topology: styles.getPropertyValue('--text-tertiary').trim(),
      correlated_with: styles.getPropertyValue('--status-warning').trim(),
      progresses_to: styles.getPropertyValue('--accent-primary').trim(),
    };
    model.edges.forEach((edge) => {
      const from = positions.get(edge.source);
      const to = positions.get(edge.target);
      if (!from || !to) return;
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
      context.strokeStyle = edgeColors[edge.type] || edgeColors.progresses_to;
      context.globalAlpha = Number.isFinite(edge.confidence) ? .35 + Math.max(0, Math.min(1, edge.confidence)) * .45 : .6;
      context.lineWidth = edge.type === 'correlated_with' ? 2 : 1.3;
      context.setLineDash(edge.type === 'topology' ? [5, 4] : []);
      context.stroke();
      context.setLineDash([]);
    });
    context.globalAlpha = 1;
    const surface = styles.getPropertyValue('--bg-surface-elevated').trim();
    const text = styles.getPropertyValue('--text-primary').trim();
    const muted = styles.getPropertyValue('--text-tertiary').trim();
    model.nodes.forEach((node) => {
      const point = positions.get(node.id);
      const selected = state.graphSelectedNode === node.id;
      context.beginPath();
      context.arc(point.x, point.y, point.radius, 0, Math.PI * 2);
      context.fillStyle = surface;
      context.fill();
      context.lineWidth = selected ? 2.5 : 1.5;
      context.strokeStyle = selected ? edgeColors.progresses_to : node.kind === 'alert' ? edgeColors.observed_on : muted;
      context.stroke();
      context.fillStyle = text;
      context.font = `500 10px ${getComputedStyle(document.body).fontFamily}`;
      context.textAlign = 'center';
      const label = node.label.length > 28 ? `${node.label.slice(0, 25)}…` : node.label;
      context.fillText(label, point.x, point.y + 29, Math.min(170, width / Math.max(1, Math.ceil(Math.sqrt(model.nodes.length)))));
    });
  }

  function renderGraphNodeList() {
    const list = $('#graphNodeList');
    list.replaceChildren();
    (state.graphModel?.nodes || []).forEach((node) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${titleCase(node.kind)} · ${node.label}`;
      button.dataset.graphNode = node.id;
      button.setAttribute('aria-pressed', 'false');
      item.append(button);
      list.append(item);
    });
  }

  function selectGraphNode(node) {
    if (!node) return;
    state.graphSelectedNode = node.id;
    $$('#graphNodeList [data-graph-node]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.graphNode === node.id)));
    const connected = (state.graphModel?.edges || []).filter((edge) => edge.source === node.id || edge.target === node.id)
      .map((edge) => `${edge.type.replaceAll('_', ' ')} ${edge.source === node.id ? 'to' : 'from'} ${(state.graphModel.nodeById.get(edge.source === node.id ? edge.target : edge.source)?.label || 'unknown node')}`);
    $('#graphNodeTitle').textContent = node.label;
    $('#graphNodeDescription').textContent = `${titleCase(node.kind)} evidence${connected.length ? ` · ${connected.join('; ')}` : ' · no linked graph edges'}. Select an incident to inspect its evidence record.`;
    drawGraph();
  }

  function initGraph() {
    const canvas = $('#attackGraphCanvas');
    if (!canvas) return;
    state.graphCanvas = canvas;
    if ('ResizeObserver' in window) {
      state.graphObserver = new ResizeObserver(() => drawGraph());
      state.graphObserver.observe($('#graphStage'));
    } else {
      window.addEventListener('resize', drawGraph, { passive: true });
    }
    canvas.addEventListener('click', (event) => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const entries = [...(canvas._nodePositions || new Map()).entries()];
      const hit = entries.reverse().find(([, point]) => Math.hypot(point.x - x, point.y - y) <= 20);
      if (hit) selectGraphNode(state.graphModel.nodeById.get(hit[0]));
    });
    $('#graphNodeList').addEventListener('click', (event) => {
      const button = event.target.closest('[data-graph-node]');
      if (!button) return;
      selectGraphNode(state.graphModel?.nodeById.get(button.dataset.graphNode));
    });
    window.addEventListener('pagehide', () => state.graphObserver?.disconnect(), { once: true });
  }

  function incidentFromState(id) {
    return state.incidents.find((incident) => incident.incident_id === id);
  }

  async function openIncident(id) {
    const dialog = $('#incidentDialog');
    state.activeIncidentId = id;
    $('#incidentDialogTitle').textContent = `Incident ${id}`;
    $('#incidentDetailContent').innerHTML = '<p class="inline-state">Loading incident and investigation evidence…</p>';
    if (!dialog.open) dialog.showModal();
    const cachedIncident = incidentFromState(id);
    try {
      const [incident, investigationResult] = await Promise.allSettled([
        get(`/incidents/${encodeURIComponent(id)}`),
        get(`/incidents/${encodeURIComponent(id)}/investigation`),
      ]);
      const incidentData = incident.status === 'fulfilled' ? incident.value : cachedIncident;
      if (!incidentData) throw incident.status === 'rejected' ? incident.reason : new Error('Incident was not returned by the API.');
      const investigation = investigationResult.status === 'fulfilled' ? investigationResult.value : null;
      renderIncidentDetail(incidentData, investigation, investigationResult.status === 'rejected' ? investigationResult.reason.message : null);
    } catch (error) {
      $('#incidentDetailContent').innerHTML = `<p class="inline-state">Unable to load incident: ${escapeHtml(error.message)}</p>`;
    }
  }

  function investigationEvidence(investigation) {
    return investigation?.evidence?.evidence || [];
  }

  function riskEvidence(investigation) {
    return investigationEvidence(investigation).find((item) => item.kind === 'risk')?.payload || null;
  }

  function renderIncidentDetail(incident, investigation, investigationError) {
    const risk = riskEvidence(investigation);
    const mappings = investigationEvidence(investigation).filter((item) => item.kind === 'attack_mapping');
    const states = INCIDENT_TRANSITIONS[incident.status] || [];
    const statusOptions = [incident.status, ...states].map((status) => `<option value="${escapeHtml(status)}" ${status === incident.status ? 'selected' : ''}>${escapeHtml(titleCase(status))}${status === incident.status ? ' · current' : ''}</option>`).join('');
    const mappingItems = mappings.length ? `<ul class="detail-chip-list">${mappings.map((item) => `<li>${escapeHtml(item.payload?.technique_id || 'Technique')} · ${escapeHtml(item.payload?.technique_name || 'Unspecified mapping')} · ${escapeHtml(item.payload?.tactic || 'Tactic unavailable')}</li>`).join('')}</ul>` : '<p>No ATT&amp;CK mappings are present in the investigation artifact.</p>';
    const riskText = risk && Number.isFinite(Number(risk.risk_score)) ? `${(Number(risk.risk_score) * 100).toFixed(0)}% · ${titleCase(risk.risk_level || 'assessed')}` : 'Risk assessment unavailable';
    const errorText = investigationError ? `<p class="inline-state">Investigation details: ${escapeHtml(investigationError)}</p>` : '';
    $('#incidentDetailContent').innerHTML = `
      <div class="incident-summary-grid">
        <div class="detail-fact"><span>Status</span><strong>${badge(incident.status, incident.status)}</strong></div>
        <div class="detail-fact"><span>Severity</span><strong>${badge(incident.severity, incident.severity)}</strong></div>
        <div class="detail-fact"><span>Risk assessment</span><strong>${escapeHtml(riskText)}</strong></div>
        <div class="detail-fact"><span>Correlation confidence</span><strong>${Number.isFinite(Number(incident.confidence)) ? `${(Number(incident.confidence) * 100).toFixed(0)}%` : '—'}</strong></div>
        <div class="detail-fact"><span>First observed</span><strong>${escapeHtml(formatDate(incident.first_seen))}</strong></div>
        <div class="detail-fact"><span>Last observed</span><strong>${escapeHtml(formatDate(incident.last_seen))}</strong></div>
      </div>
      <div class="detail-block"><h3>Affected assets</h3>${incident.affected_assets?.length ? `<ul class="detail-chip-list">${incident.affected_assets.map((asset) => `<li>${escapeHtml(asset)}</li>`).join('')}</ul>` : '<p>No affected asset IDs are recorded.</p>'}</div>
      <div class="detail-block"><h3>Related alerts</h3>${incident.alert_ids?.length ? `<ul class="detail-chip-list">${incident.alert_ids.map((alertId) => `<li>${escapeHtml(alertId)}</li>`).join('')}</ul>` : '<p>No related alert IDs are recorded.</p>'}</div>
      <div class="detail-block"><h3>ATT&amp;CK for ICS mappings</h3>${mappingItems}</div>
      <div class="detail-block"><h3>Risk explanation</h3>${risk?.reasons?.length ? `<ul class="detail-chip-list">${risk.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>` : '<p>Risk reasoning is not available in the persisted investigation data.</p>'}</div>
      ${errorText}
      <form class="detail-toolbar" id="incidentStatusForm" data-incident-id="${escapeHtml(incident.incident_id)}">
        <label class="select-field"><span>Update incident status</span><select name="status">${statusOptions}</select></label>
        <label class="select-field"><span>Analyst note (optional)</span><input name="note" type="text" placeholder="Add a short status note"></label>
        <button class="button button-secondary" type="submit" ${states.length ? '' : 'disabled'}>Save status</button>
        <button class="button button-secondary" type="button" data-create-case="${escapeHtml(incident.incident_id)}">Create case</button>
      </form>`;
  }

  async function updateIncidentStatus(form) {
    const formData = new FormData(form);
    const incidentId = form.dataset.incidentId;
    try {
      await patch(`/incidents/${encodeURIComponent(incidentId)}/status`, {
        status: formData.get('status'),
        note: String(formData.get('note') || '').trim() || null,
      });
      showToast(`Incident ${incidentId} status updated.`, 'success');
      await refreshData();
      await openIncident(incidentId);
    } catch (error) {
      showToast(`Unable to update incident: ${error.message}`, 'error');
    }
  }

  async function createCase(incidentId) {
    try {
      const created = await post('/cases', { incident_id: incidentId });
      showToast(`Case ${created.case_id} created.`, 'success');
      await refreshData();
      openCase(created.case_id);
    } catch (error) {
      showToast(`Unable to create case: ${error.message}`, 'error');
    }
  }

  function selectDossierTab(tabName, focus = false) {
    const tabs = $$('[data-dossier-tab]');
    tabs.forEach((tab) => {
      const selected = tab.dataset.dossierTab === tabName;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute('aria-controls'));
      if (panel) panel.hidden = !selected;
      if (selected && focus) tab.focus();
    });
  }

  async function openCase(caseId) {
    state.activeCaseId = caseId;
    $('#caseDialogTitle').textContent = `Case ${caseId}`;
    ['overview', 'evidence', 'timeline', 'hypotheses', 'dag', 'mapping', 'provenance', 'feedback'].forEach((name) => {
      const target = $(`#dossier-${name}-content`);
      if (target) target.innerHTML = '<p class="inline-state">Loading dossier section…</p>';
    });
    $('#dossier-feedback-content').innerHTML = '<p class="inline-state">Loading analyst feedback</p>';
    selectDossierTab('overview');
    if (!$('#caseDialog').open) $('#caseDialog').showModal();
    try {
      const dossier = await get(`/cases/${encodeURIComponent(caseId)}`);
      renderDossier(dossier);
    } catch (error) {
      $('#dossier-overview-content').innerHTML = `<p class="inline-state">Unable to load case dossier: ${escapeHtml(error.message)}</p>`;
    }
  }

  function evidenceSummary(item) {
    const payload = item.payload || {};
    if (item.kind === 'alert') return `Alert ${payload.label || item.evidence_id} · ${payload.metric || 'metric not supplied'} · ${titleCase(payload.severity || 'severity unavailable')}`;
    if (item.kind === 'incident') return `Incident record · ${titleCase(payload.severity || 'severity unavailable')} · ${payload.alert_ids?.length || 0} related alert IDs`;
    if (item.kind === 'risk') return `Risk assessment · ${payload.risk_level || 'level unavailable'} · score ${payload.risk_score ?? 'unavailable'}`;
    if (item.kind === 'asset') return `Asset context · ${payload.label || payload.asset_id || 'label unavailable'}`;
    if (item.kind === 'attack_mapping') return `${payload.technique_id || 'Technique'} · ${payload.technique_name || 'name unavailable'} · ${payload.tactic || 'tactic unavailable'}`;
    if (item.kind === 'graph_edge') return `Graph relationship · ${payload.edge_type || 'type unavailable'} · confidence ${payload.confidence ?? 'unavailable'}`;
    return `${titleCase(item.kind || 'evidence')} · ${payload.status || payload.note || 'recorded context'}`;
  }

  function renderEvidenceItem(item, index) {
    const payload = item.payload || {};
    return `<article class="evidence-item" data-evidence-id="${escapeHtml(item.evidence_id)}">
      <header><strong>${escapeHtml(titleCase(item.kind))}</strong><code>${escapeHtml(item.evidence_id)}</code></header>
      <p>${escapeHtml(evidenceSummary(item))}</p>
      <p class="cell-subtext">Source: ${escapeHtml(item.source || 'not supplied')} · Observed: ${escapeHtml(formatDate(item.observed_at))}</p>
      <details><summary>Inspect evidence payload</summary><pre>${escapeHtml(JSON.stringify(payload, null, 2))}</pre></details>
    </article>`;
  }

  function renderDossier(dossier) {
    const caseData = dossier.case || {};
    const investigation = dossier.investigation || {};
    const evidence = investigationEvidence(investigation);
    const timeline = investigation.timeline?.events || [];
    const hypotheses = investigation.hypotheses || [];
    const narrative = investigation.narrative || {};
    const provenance = dossier.provenance || {};
    const feedback = dossier.feedback || [];
    const risk = riskEvidence(investigation);

    $('#caseDialogTitle').textContent = `${caseData.case_id || 'Case'} · ${caseData.title || 'Investigation dossier'}`;
    $('#dossier-overview-content').innerHTML = `
      <div class="incident-summary-grid">
        <div class="detail-fact"><span>Case status</span><strong>${badge(caseData.status, caseData.status)}</strong></div>
        <div class="detail-fact"><span>Linked incident</span><strong class="mono">${escapeHtml(caseData.incident_id || '—')}</strong></div>
        <div class="detail-fact"><span>Assigned analyst</span><strong>${escapeHtml(caseData.assignee || 'Unassigned')}</strong></div>
        <div class="detail-fact"><span>Evidence records</span><strong>${formatNumber(evidence.length)}</strong></div>
        <div class="detail-fact"><span>Working hypotheses</span><strong>${formatNumber(hypotheses.length)}</strong></div>
        <div class="detail-fact"><span>Risk context</span><strong>${escapeHtml(risk?.risk_level ? titleCase(risk.risk_level) : 'Not available')}</strong></div>
      </div>
      <div class="detail-block"><h3>Investigation narrative</h3><div class="dossier-narrative"><p>${escapeHtml(narrative.summary || 'No narrative is available for this case.')}</p>
        ${narrative.key_findings?.length ? `<h4>Key findings</h4><ul>${narrative.key_findings.map((finding) => `<li>${escapeHtml(finding)}</li>`).join('')}</ul>` : ''}
        ${narrative.next_questions?.length ? `<h4>Next questions</h4><ul>${narrative.next_questions.map((question) => `<li>${escapeHtml(question)}</li>`).join('')}</ul>` : ''}
        <p class="cell-subtext">Provider: ${escapeHtml(narrative.provider || 'not identified')} · Citation presence does not establish that a claim is semantically correct.</p>
        ${narrative.cited_evidence_ids?.length ? `<div class="evidence-refs">${narrative.cited_evidence_ids.map((id) => `<button class="citation-button" type="button" data-open-evidence="${escapeHtml(id)}">Evidence ${escapeHtml(id)}</button>`).join('')}</div>` : '<p>No evidence citations were returned.</p>'}
      </div></div>
      <div class="detail-toolbar"><button class="button button-secondary" type="button" data-open-incident="${escapeHtml(caseData.incident_id || '')}">Open linked incident</button><span class="panel-description">Created ${escapeHtml(formatDate(caseData.created_at))} · Updated ${escapeHtml(formatDate(caseData.updated_at))}</span></div>`;

    $('#dossier-evidence-content').innerHTML = evidence.length
      ? `<div class="evidence-list">${evidence.map(renderEvidenceItem).join('')}</div>`
      : '<p class="inline-state">This investigation returned no evidence records.</p>';

    $('#dossier-timeline-content').innerHTML = timeline.length
      ? `<ol class="timeline-list">${timeline.map((event) => `<li class="timeline-item"><time>${escapeHtml(formatDate(event.timestamp))}</time><div><h3>${escapeHtml(titleCase(event.event_type))} · ${escapeHtml(String(event.sequence ?? ''))}</h3><p>${escapeHtml(event.summary || 'No event summary')}</p><div class="evidence-refs">${(event.evidence_ids || []).map((id) => `<button class="citation-button" type="button" data-open-evidence="${escapeHtml(id)}">${escapeHtml(id)}</button>`).join('')}</div></div></li>`).join('')}</ol>`
      : '<p class="inline-state">No timestamped events are available in this timeline.</p>';

    $('#dossier-hypotheses-content').innerHTML = hypotheses.length
      ? `<div class="hypothesis-list">${hypotheses.map((hypothesis) => `<article class="hypothesis-item"><header><h3>${escapeHtml(hypothesis.title || hypothesis.hypothesis_id)}</h3><span class="hypothesis-score">${Number.isFinite(Number(hypothesis.confidence)) ? `Confidence ${(Number(hypothesis.confidence) * 100).toFixed(0)}%` : 'Confidence unavailable'}</span></header><p><strong>Hypothesis, not verified finding.</strong> ${escapeHtml(hypothesis.rationale || 'No rationale supplied.')}</p><div class="evidence-refs">${(hypothesis.evidence_ids || []).map((id) => `<button class="citation-button" type="button" data-open-evidence="${escapeHtml(id)}">${escapeHtml(id)}</button>`).join('')}</div></article>`).join('')}</div>`
      : '<p class="inline-state">No hypotheses were returned for this case.</p>';

    const orchestration = dossier.orchestration;
    $('#dossier-dag-content').innerHTML = orchestration
      ? `<h3>Investigation orchestration</h3><p>Task result data is returned for this dossier. The API does not expose task dependencies or individual task status.</p><div class="provenance-summary"><div class="detail-fact"><span>Plan ID</span><strong class="mono">${escapeHtml(orchestration.plan_id || '—')}</strong></div><div class="detail-fact"><span>Completed task IDs</span><strong>${formatNumber(orchestration.completed_tasks?.length || 0)}</strong></div><div class="detail-fact"><span>Ledger integrity</span><strong>${escapeHtml(String(orchestration.ledger_integrity ?? 'Not reported'))}</strong></div></div><ul class="dag-list">${(orchestration.completed_tasks || []).map((task) => `<li>${escapeHtml(task)} · completed</li>`).join('')}</ul>`
      : '<p class="inline-state">No orchestration outcome is attached to this dossier. The current dossier endpoint does not expose a live task DAG or task state.</p>';

    const mappingEvidence = evidence.filter((item) => item.kind === 'attack_mapping');
    $('#dossier-mapping-content').innerHTML = mappingEvidence.length
      ? `<div class="hypothesis-list">${mappingEvidence.map((item) => `<article class="evidence-item"><header><strong>${escapeHtml(item.payload?.technique_id || 'Technique')}</strong><code>${escapeHtml(titleCase(item.payload?.tactic || 'tactic unavailable'))}</code></header><p>${escapeHtml(item.payload?.technique_name || 'Technique name unavailable')}</p><p>Mapping confidence: ${Number.isFinite(Number(item.payload?.confidence)) ? `${(Number(item.payload.confidence) * 100).toFixed(0)}%` : 'not reported'}</p><p class="cell-subtext">A mapping is investigative context, not confirmation of an attack.</p><div class="evidence-refs">${(item.payload?.supporting_evidence || []).map((id) => `<button class="citation-button" type="button" data-open-evidence="${escapeHtml(id)}">${escapeHtml(id)}</button>`).join('')}</div></article>`).join('')}</div>`
      : '<p class="inline-state">No ATT&amp;CK for ICS mappings are attached to this evidence bundle.</p>';

    $('#dossier-provenance-content').innerHTML = `
      <div class="provenance-summary"><div class="detail-fact"><span>Evidence count</span><strong>${formatNumber(provenance.evidence_count ?? 0)}</strong></div><div class="detail-fact"><span>Record chain</span><strong>${provenance.is_valid === true ? badge('success', 'Verified') : provenance.is_valid === false ? badge('critical', 'Invalid') : 'Not verified'}</strong></div><div class="detail-fact"><span>Linked incident</span><strong class="mono">${escapeHtml(provenance.incident_id || caseData.incident_id || '—')}</strong></div></div>
      <p class="panel-description">${escapeHtml(provenance.verification_note || 'The provenance API did not return a verification note. Hash-chain validity describes stored record integrity; it does not prove the truth of the underlying evidence.')}</p>
      ${provenance.records?.length ? `<div class="evidence-list">${provenance.records.map((record) => `<article class="provenance-item"><header><strong>${escapeHtml(titleCase(record.kind))} · ${escapeHtml(record.evidence_id)}</strong><code>${escapeHtml(formatDate(record.recorded_at))}</code></header><p>Source ${escapeHtml(record.source || 'not supplied')} · Custodian ${escapeHtml(record.custodian || 'not supplied')}</p><details><summary>SHA-256 payload digest</summary><code>${escapeHtml(record.payload_hash || 'Not supplied')}</code></details></article>`).join('')}</div>` : '<p class="inline-state">No provenance records were returned.</p>'}`;

    $('#dossier-feedback-content').innerHTML = feedback.length
      ? `<div class="feedback-list">${feedback.map((item) => `<article class="feedback-item"><header><strong>${escapeHtml(titleCase(item.feedback_type))}</strong><code>${escapeHtml(item.analyst_id || 'Analyst not supplied')}</code></header><p>Target ${escapeHtml(item.target_id || 'not supplied')} · ${escapeHtml(formatDate(item.created_at))}</p><p>${escapeHtml(item.comment || 'No comment recorded.')}</p>${item.adjusted_confidence != null ? `<p>Adjusted confidence: ${escapeHtml(item.adjusted_confidence)}</p>` : ''}</article>`).join('')}</div>`
      : '<p class="inline-state">No analyst feedback has been recorded for this case.</p>';
  }

  async function submitFeedback(form) {
    const values = new FormData(form);
    const confidenceValue = String(values.get('adjusted_confidence') || '').trim();
    const payload = {
      analyst_id: String(values.get('analyst_id') || '').trim(),
      feedback_type: values.get('feedback_type'),
      target_id: String(values.get('target_id') || '').trim(),
      adjusted_confidence: confidenceValue ? Number(confidenceValue) : null,
      comment: String(values.get('comment') || '').trim() || null,
    };
    try {
      await post(`/cases/${encodeURIComponent(state.activeCaseId)}/feedback`, payload);
      showToast('Analyst feedback recorded.', 'success');
      form.reset();
      await openCase(state.activeCaseId);
      selectDossierTab('feedback');
    } catch (error) {
      showToast(`Unable to record feedback: ${error.message}`, 'error');
    }
  }

  function openEvidence(evidenceId) {
    selectDossierTab('evidence');
    const items = $$('#dossier-evidence-content [data-evidence-id]');
    const target = items.find((item) => item.dataset.evidenceId === evidenceId);
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      target.classList.add('evidence-highlight');
      window.setTimeout(() => target.classList.remove('evidence-highlight'), 1600);
    } else {
      showToast(`Evidence ${evidenceId} is not present in this dossier.`, 'warning');
    }
  }

  async function loadResponsePlans() {
    if (state.responseLoadInFlight) return;
    state.responseLoadInFlight = true;
    const container = $('#responsePlans');
    container.innerHTML = '<p class="inline-state">Loading persisted response plans…</p>';
    try {
      const data = await get('/response/plans?limit=100');
      state.responsePlans = Array.isArray(data?.plans) ? data.plans : [];
      renderResponsePlans();
    } catch (error) {
      container.innerHTML = `<p class="inline-state">Unable to load response plans: ${escapeHtml(error.message)}</p>`;
      $('#responsePlanCount').textContent = 'Unavailable';
    } finally {
      state.responseLoadInFlight = false;
    }
  }

  function latestExecution(plan, actionId) {
    return [...(plan.executions || [])].filter((execution) => execution.action_id === actionId).sort((left, right) => String(right.executed_at).localeCompare(String(left.executed_at)))[0] || null;
  }

  function approvalFor(plan, actionId) {
    return (plan.approvals || []).find((approval) => approval.action_id === actionId) || null;
  }

  function renderResponsePlans() {
    const container = $('#responsePlans');
    $('#responsePlanCount').textContent = `${state.responsePlans.length} plan${state.responsePlans.length === 1 ? '' : 's'}`;
    if (!state.responsePlans.length) {
      container.innerHTML = '<div class="panel empty-panel"><p class="inline-state">No response plans are persisted. Select an incident and create a recommendation to review the authorization lifecycle.</p></div>';
      return;
    }
    container.innerHTML = state.responsePlans.map((plan) => `
      <article class="response-plan">
        <header class="response-plan-header"><div><h3>${escapeHtml(plan.plan_id)}</h3><p>Incident ${escapeHtml(plan.incident_id)}${plan.case_id ? ` · Case ${escapeHtml(plan.case_id)}` : ''} · Created ${escapeHtml(formatDate(plan.created_at))}</p></div><button class="button button-secondary" type="button" data-open-incident="${escapeHtml(plan.incident_id)}">Review incident</button></header>
        <div class="response-actions">${(plan.actions || []).map((action) => {
          const approval = approvalFor(plan, action.action_id);
          const execution = latestExecution(plan, action.action_id);
          const approvalState = approval?.state || (action.requires_approval ? 'pending' : 'approved');
          const executionState = execution?.status || 'not_executed';
          const approvalRequestId = approval?.request_id || '';
          const actionPayload = escapeHtml(JSON.stringify({ planId: plan.plan_id, action, approval }));
          const buttons = [];
          if (action.requires_approval && approvalState === 'pending') buttons.push(`<button class="button button-secondary" type="button" data-review-approval="${actionPayload}">Review approval</button>`);
          if ((!action.requires_approval || approvalState === 'approved') && !execution) buttons.push(`<button class="button button-primary" type="button" data-run-execution="${actionPayload}">Run authorized simulation</button>`);
          if (execution?.status === 'success' && action.reversible) buttons.push(`<button class="button button-secondary" type="button" data-rollback="${escapeHtml(JSON.stringify({ executionId: execution.execution_id, action: action.action_id }))}">Record rollback</button>`);
          return `<div class="response-action">
            <div><h4>${escapeHtml(titleCase(action.action_type))}</h4><p>${escapeHtml(action.description || 'No recommendation description was supplied.')}</p><p class="cell-subtext">Target: ${escapeHtml(action.target_id || 'not supplied')} · ${action.reversible ? 'Reversible' : 'No rollback declared'}</p></div>
            <div class="response-action-meta"><span>Approval</span>${badge(approvalState === 'not_required' ? 'approved' : approvalState, approvalState === 'approved' && !action.requires_approval ? 'not required' : approvalState)}<p class="cell-subtext">${approval?.approver ? `By ${escapeHtml(approval.approver)}` : approvalRequestId ? escapeHtml(approvalRequestId) : 'No request ID returned'}</p></div>
            <div class="response-action-meta"><span>Execution</span>${badge(executionState === 'not_executed' ? 'info' : executionState, executionState === 'not_executed' ? 'not executed' : executionState)}<p class="cell-subtext">${execution ? escapeHtml(formatDate(execution.executed_at)) : 'Waiting for separate action'}</p></div>
            <div class="response-action-controls">${buttons.join('') || '<span class="panel-description">No action available in this state.</span>'}</div>
          </div>${execution ? `<div class="execution-record"><strong>${escapeHtml(execution.execution_id)} · ${escapeHtml(titleCase(execution.status))}</strong><p>${escapeHtml(execution.error || execution.output?.status_message || 'Execution outcome recorded by the API.')}</p></div>` : ''}`;
        }).join('') || '<p class="inline-state">This plan contains no response actions.</p>'}</div>
      </article>`).join('');
  }

  async function createResponsePlan(form) {
    const incidentId = $('#responseIncidentSelect').value;
    if (!incidentId) {
      showToast('Choose an incident before creating a response plan.', 'warning');
      return;
    }
    const incident = incidentFromState(incidentId);
    try {
      const [investigation] = await Promise.all([
        get(`/incidents/${encodeURIComponent(incidentId)}/investigation`),
      ]);
      const risk = riskEvidence(investigation);
      if (!risk || !Number.isFinite(Number(risk.risk_score))) throw new Error('No persisted risk assessment is available for this incident.');
      const techniqueIds = investigationEvidence(investigation)
        .filter((item) => item.kind === 'attack_mapping' && item.payload?.technique_id)
        .map((item) => String(item.payload.technique_id));
      const payload = {
        incident_id: incidentId,
        technique_ids: techniqueIds.length ? [...new Set(techniqueIds)] : [],
        risk_score: Number(risk.risk_score),
        affected_assets: Array.isArray(incident?.affected_assets) ? incident.affected_assets : [],
      };
      await post('/response/plans', payload);
      showToast('Response recommendation created. No approval or execution has occurred.', 'success');
      form.reset();
      await loadResponsePlans();
    } catch (error) {
      showToast(`Unable to create response plan: ${error.message}`, 'error');
    }
  }

  function openApprovalReview(encodedPayload) {
    try {
      const data = JSON.parse(encodedPayload);
      state.pendingApproval = data;
      const { action, approval } = data;
      $('#approvalActionSummary').innerHTML = `
        <div class="incident-summary-grid">
          <div class="detail-fact"><span>Plan</span><strong class="mono">${escapeHtml(data.planId)}</strong></div>
          <div class="detail-fact"><span>Approval request</span><strong class="mono">${escapeHtml(approval?.request_id || 'Not returned')}</strong></div>
          <div class="detail-fact"><span>Severity</span><strong>${badge(action.severity, action.severity)}</strong></div>
          <div class="detail-fact"><span>Action</span><strong>${escapeHtml(titleCase(action.action_type))}</strong></div>
          <div class="detail-fact"><span>Target</span><strong class="mono">${escapeHtml(action.target_id)}</strong></div>
          <div class="detail-fact"><span>Current state</span><strong>${badge(approval?.state || 'pending')}</strong></div>
        </div>
        <div class="detail-block"><h3>Recommendation</h3><p>${escapeHtml(action.description || 'No description returned.')}</p><p>The response schema links this recommendation to its incident, but does not attach evidence IDs to the individual action.</p></div>`;
      $('#approvalForm').reset();
      if (!$('#approvalDialog').open) $('#approvalDialog').showModal();
      $('#approvalForm [name="approver"]').focus();
    } catch (_) {
      showToast('Unable to open the approval review for this action.', 'error');
    }
  }

  async function decideApproval(decision) {
    const pending = state.pendingApproval;
    if (!pending?.approval?.request_id) return;
    const form = $('#approvalForm');
    const values = new FormData(form);
    const approver = String(values.get('approver') || '').trim();
    const reason = String(values.get('reason') || '').trim();
    if (!approver) {
      $('#approvalForm [name="approver"]').focus();
      showToast('Enter the analyst ID that is recording this decision.', 'warning');
      return;
    }
    if (decision === 'reject' && !reason) {
      $('#approvalForm [name="reason"]').focus();
      showToast('Add a reason when rejecting a response request.', 'warning');
      return;
    }
    const path = `/response/requests/${encodeURIComponent(pending.approval.request_id)}/${decision === 'grant' ? 'grant' : 'reject'}`;
    try {
      await post(path, { approver, reason: reason || null });
      $('#approvalDialog').close();
      state.pendingApproval = null;
      showToast(`Approval request ${decision === 'grant' ? 'approved' : 'rejected'}. Execution remains a separate action.`, 'success');
      await loadResponsePlans();
    } catch (error) {
      showToast(`Unable to record decision: ${error.message}`, 'error');
    }
  }

  function openExecutionConfirmation(encodedPayload) {
    try {
      const data = JSON.parse(encodedPayload);
      state.pendingExecution = data;
      const action = data.action;
      $('#executionActionSummary').innerHTML = `
        <div class="incident-summary-grid">
          <div class="detail-fact"><span>Plan</span><strong class="mono">${escapeHtml(data.planId)}</strong></div>
          <div class="detail-fact"><span>Action</span><strong>${escapeHtml(titleCase(action.action_type))}</strong></div>
          <div class="detail-fact"><span>Target</span><strong class="mono">${escapeHtml(action.target_id)}</strong></div>
        </div><div class="detail-block"><h3>Action description</h3><p>${escapeHtml(action.description || 'No description returned.')}</p></div>`;
      $('#executionForm').reset();
      if (!$('#executionDialog').open) $('#executionDialog').showModal();
      $('#executionForm [name="confirm_simulation"]').focus();
    } catch (_) {
      showToast('Unable to open execution confirmation.', 'error');
    }
  }

  async function executeSimulation(form) {
    const pending = state.pendingExecution;
    const values = new FormData(form);
    if (String(values.get('confirm_text') || '') !== 'SIMULATE') {
      $('#executionForm [name="confirm_text"]').focus();
      showToast('Type SIMULATE exactly to record this execution.', 'warning');
      return;
    }
    if (!values.get('confirm_simulation')) {
      showToast('Confirm that this is a safe simulation before continuing.', 'warning');
      return;
    }
    const action = pending.action;
    try {
      const result = await post('/response/actions/execute', {
        plan_id: pending.planId,
        action_id: action.action_id,
        action_type: action.action_type,
        target_id: action.target_id,
        severity: action.severity,
        description: action.description,
        parameters: action.parameters || {},
        reversible: Boolean(action.reversible),
        requires_approval: Boolean(action.requires_approval),
        approval_request_id: pending.approval?.request_id || null,
      });
      $('#executionDialog').close();
      state.pendingExecution = null;
      showToast(`Simulation ${result.execution_id} recorded as ${titleCase(result.status)}.`, result.status === 'success' ? 'success' : 'error');
      await loadResponsePlans();
    } catch (error) {
      showToast(`Execution was not recorded: ${error.message}`, 'error');
    }
  }

  async function rollbackExecution(encodedPayload) {
    let data;
    try { data = JSON.parse(encodedPayload); } catch (_) { return; }
    state.pendingRollback = data;
    $('#rollbackSummary').textContent = `Record a rollback state for simulation ${data.executionId}? This writes a rollback record to the API.`;
    if (!$('#rollbackDialog').open) $('#rollbackDialog').showModal();
  }

  async function confirmRollback() {
    const data = state.pendingRollback;
    if (!data?.executionId) return;
    try {
      await post(`/response/executions/${encodeURIComponent(data.executionId)}/rollback`, {});
      $('#rollbackDialog').close();
      state.pendingRollback = null;
      showToast(`Rollback recorded for ${data.executionId}.`, 'success');
      await loadResponsePlans();
    } catch (error) {
      showToast(`Unable to record rollback: ${error.message}`, 'error');
    }
  }

  function renderPalette(query = '') {
    const normalized = query.trim().toLowerCase();
    const items = [];
    const tabs = [
      ['dashboard', 'Open Command Center'], ['incidents', 'Open Incidents'],
      ['cases', 'Open Case Workspace'], ['response', 'Open Response Planner'],
      ['benchmarks', 'Open Research Benchmarks'],
    ];
    tabs.forEach(([tab, label]) => items.push({ label, type: 'Section', html: `<button class="command-result" type="button" data-palette-tab="${tab}"><span>${label}</span><span>Section</span></button>` }));
    state.incidents.forEach((incident) => items.push({ label: `${incident.incident_id} ${incident.status} ${(incident.affected_assets || []).join(' ')}`, type: 'Incident', html: `<button class="command-result" type="button" data-open-incident="${escapeHtml(incident.incident_id)}"><span>${escapeHtml(incident.incident_id)} · ${escapeHtml(titleCase(incident.status))}</span><span>Incident</span></button>` }));
    state.cases.forEach((item) => items.push({ label: `${item.case_id} ${item.title} ${item.status}`, type: 'Case', html: `<button class="command-result" type="button" data-open-case="${escapeHtml(item.case_id)}"><span>${escapeHtml(item.case_id)} · ${escapeHtml(item.title)}</span><span>Case</span></button>` }));
    const filtered = normalized ? items.filter((item) => item.label.toLowerCase().includes(normalized)) : items.slice(0, 12);
    $('#paletteResults').innerHTML = filtered.length ? filtered.slice(0, 16).map((item) => item.html).join('') : '<p class="inline-state">No matching incidents, cases, or sections.</p>';
  }

  function openCommandPalette() {
    const dialog = $('#commandPalette');
    if (!dialog.open) dialog.showModal();
    renderPalette($('#paletteSearch').value);
    $('#paletteSearch').focus();
  }

  function initTheme() {
    const root = document.documentElement;
    let theme = 'dark';
    try { theme = localStorage.getItem('aegis-theme') || 'dark'; } catch (_) {}
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    const button = $('[data-theme-toggle]');
    const update = () => button?.setAttribute('aria-label', `Switch to ${root.dataset.theme === 'light' ? 'dark' : 'light'} appearance`);
    button?.addEventListener('click', () => {
      root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
      try { localStorage.setItem('aegis-theme', root.dataset.theme); } catch (_) {}
      update();
      drawGraph();
    });
    update();
  }

  function initNavigation() {
    document.addEventListener('click', (event) => {
      const tabLink = event.target.closest('[data-tab]');
      if (tabLink) {
        event.preventDefault();
        setTab(tabLink.dataset.tab);
        return;
      }
      const openTab = event.target.closest('[data-open-tab], [data-palette-tab]');
      if (openTab) {
        const tab = openTab.dataset.openTab || openTab.dataset.paletteTab;
        $('#commandPalette').open && $('#commandPalette').close();
        setTab(tab);
      }
    });
    document.addEventListener('click', (event) => {
      const close = event.target.closest('[data-close-dialog]');
      if (close) document.getElementById(close.dataset.closeDialog)?.close();
    });
    $$('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => {
      const target = document.getElementById(button.dataset.closeDialog);
      if (target?.open) target.close();
    }));
    const current = location.hash.replace(/^#/, '').replace(/-view$/, '');
    if (['dashboard', 'incidents', 'cases', 'response', 'benchmarks'].includes(current)) setTab(current);
  }

  function initEvents() {
    document.addEventListener('click', (event) => {
      const refresh = event.target.closest('[data-action="refresh"]');
      if (refresh) refreshData();
      const fit = event.target.closest('[data-action="fit-graph"]');
      if (fit) { state.graphSelectedNode = null; drawGraph(); }
      const incidentButton = event.target.closest('[data-open-incident]');
      if (incidentButton?.dataset.openIncident) openIncident(incidentButton.dataset.openIncident);
      const caseButton = event.target.closest('[data-open-case]');
      if (caseButton?.dataset.openCase) openCase(caseButton.dataset.openCase);
      const createCaseButton = event.target.closest('[data-create-case]');
      if (createCaseButton) createCase(createCaseButton.dataset.createCase);
      const evidenceButton = event.target.closest('[data-open-evidence]');
      if (evidenceButton) openEvidence(evidenceButton.dataset.openEvidence);
      const approvalButton = event.target.closest('[data-review-approval]');
      if (approvalButton) openApprovalReview(approvalButton.dataset.reviewApproval);
      const executionButton = event.target.closest('[data-run-execution]');
      if (executionButton) openExecutionConfirmation(executionButton.dataset.runExecution);
      const rollbackButton = event.target.closest('[data-rollback]');
      if (rollbackButton) rollbackExecution(rollbackButton.dataset.rollback);
      const confirmRollbackButton = event.target.closest('[data-confirm-rollback]');
      if (confirmRollbackButton) confirmRollback();
      const decisionButton = event.target.closest('[data-decision]');
      if (decisionButton) decideApproval(decisionButton.dataset.decision);
    });

    $('#incidentSearch').addEventListener('input', renderIncidentsTable);
    $('#incidentStatusFilter').addEventListener('change', renderIncidentsTable);
    $('#createPlanForm').addEventListener('submit', (event) => { event.preventDefault(); createResponsePlan(event.currentTarget); });
    $('#incidentDialog').addEventListener('submit', (event) => {
      if (event.target.id === 'incidentStatusForm') { event.preventDefault(); updateIncidentStatus(event.target); }
    });
    $('#feedbackForm').addEventListener('submit', (event) => { event.preventDefault(); submitFeedback(event.currentTarget); });
    $('#approvalDialog').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) event.currentTarget.close();
    });
    $('#executionDialog').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) event.currentTarget.close();
    });
    $('#executionForm').addEventListener('submit', (event) => { event.preventDefault(); executeSimulation(event.currentTarget); });
    $('#paletteSearch').addEventListener('input', (event) => renderPalette(event.currentTarget.value));
    $('#commandPalette').addEventListener('close', () => $('[data-command-palette-trigger]')?.focus({ preventScroll: true }));
    $('[data-command-palette-trigger]').addEventListener('click', openCommandPalette);
    window.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openCommandPalette();
      }
      if (event.key === 'Escape') {
        $$('.mobile-navigation').forEach((menu) => { menu.open = false; });
      }
    });
    $$('.dossier-tabs [data-dossier-tab]').forEach((tab) => {
      tab.addEventListener('click', () => selectDossierTab(tab.dataset.dossierTab));
      tab.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const tabs = $$('.dossier-tabs [data-dossier-tab]');
        const currentIndex = tabs.indexOf(tab);
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        selectDossierTab(tabs[nextIndex].dataset.dossierTab, true);
      });
    });
  }

  function init() {
    initTheme();
    initGraph();
    initNavigation();
    initEvents();
    refreshData();
    loadBenchmarkExamples();
    state.pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshData();
    }, 20000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshData();
    });
    window.addEventListener('pagehide', () => {
      window.clearInterval(state.pollTimer);
      state.graphObserver?.disconnect();
    }, { once: true });
  }

  async function loadBenchmarkExamples() {
    const body = $('#benchmarkRows');
    if (!body) return;
    try {
      const response = await fetch('benchmark-results.json', { cache: 'no-store' });
      if (!response.ok) throw new Error('No generated run report is available.');
      const report = await response.json();
      state.benchmarkReport = report;
      body.innerHTML = report.runs.map((run, index) => `<tr><td class="mono">SYN-${String(index + 1).padStart(2, '0')}</td><td>${escapeHtml(titleCase(run.attack_type))}</td><td>${escapeHtml(run.magnitude)}</td><td>${escapeHtml(run.threshold)}</td><td>${escapeHtml(run.seed)}</td><td>${(Number(run.precision) * 100).toFixed(1)}%</td><td>${(Number(run.recall) * 100).toFixed(1)}%</td><td>${(Number(run.f1) * 100).toFixed(1)}%</td><td>${run.mean_detection_delay == null ? 'Not detected' : `${Number(run.mean_detection_delay).toFixed(1)} events`}</td></tr>`).join('');
      $('#benchmarkRunCount').textContent = `${report.run_count} executed runs`;
      const generated = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(report.generated_at));
      $('#benchmarkProvenance').textContent = `Controlled synthetic scenarios · seed ${report.seed} · threshold ${report.threshold} · ${report.run_count} runs · generated ${generated} · source ${String(report.source_commit).slice(0, 7)}. Not real-world equipment data.`;
      const patterns = new Set(report.runs.map((run) => run.attack_type));
      const meanF1 = report.runs.reduce((total, run) => total + Number(run.f1 || 0), 0) / Math.max(report.runs.length, 1);
      $('#dashboardResearchRuns').textContent = String(report.run_count);
      $('#dashboardResearchPatterns').textContent = String(patterns.size);
      $('#dashboardResearchF1').textContent = `${(meanF1 * 100).toFixed(1)}%`;
      $('#dashboardResearchNote').textContent = `Loaded from the deployment’s benchmark-results.json · seed ${report.seed} · threshold ${report.threshold}. These controlled synthetic results are not live telemetry.`;
      renderConnection();
    } catch (_) {
      body.innerHTML = '<tr><td colspan="9" class="table-placeholder">No generated run report is available in this build.</td></tr>';
      $('#dashboardResearchNote').textContent = 'No benchmark-results.json file is present in this deployment.';
    }
  }

  document.addEventListener('DOMContentLoaded', init, { once: true });
})();

