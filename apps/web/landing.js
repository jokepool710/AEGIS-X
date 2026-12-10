(() => {
  const architecture = {
    telemetry: {
      title: 'Receive observations',
      purpose: 'Accept and persist device observations so downstream detection can use a durable event record.',
      input: 'Sensor payloads with device, metric, value, and event time',
      output: 'Persisted telemetry events and health totals',
      implementation: 'aegis/common/storage.py · apps/api/main.py',
      docs: 'https://github.com/jokepool710/AEGIS-X/tree/main/docs/architecture/overview.md',
    },
    detection: {
      title: 'Score anomaly signals',
      purpose: 'Evaluate telemetry features with statistical and Isolation Forest detection before creating alert records.',
      input: 'Persisted telemetry observations and extracted features',
      output: 'Detection scores and alert lifecycle records',
      implementation: 'aegis/detection/ · apps/api/main.py',
      docs: 'https://github.com/jokepool710/AEGIS-X/tree/main/docs',
    },
    correlation: {
      title: 'Build incident context',
      purpose: 'Enrich alerts, correlate related observations, form incidents, and build a graph from persisted analysis artifacts.',
      input: 'Alerts, asset topology, and correlation evidence',
      output: 'Incidents, attack graph nodes and edges, and a risk assessment',
      implementation: 'aegis/correlation/ · GET /api/v1/incidents/{id}/investigation',
      docs: 'https://github.com/jokepool710/AEGIS-X/blob/main/docs/phase3-architecture.md',
    },
    mapping: {
      title: 'Map graph evidence',
      purpose: 'Associate incident graph evidence with ATT&CK for ICS techniques while retaining mapping confidence and supporting evidence.',
      input: 'Incident attack graph',
      output: 'Technique and tactic mappings with evidence references',
      implementation: 'aegis/correlation/attack_mapping.py',
      docs: 'https://github.com/jokepool710/AEGIS-X/blob/main/docs/phase3-architecture.md',
    },
    investigation: {
      title: 'Assemble an investigation',
      purpose: 'Build an evidence bundle, reconstruct a timeline, compare hypotheses, quantify uncertainty, and produce a cited narrative.',
      input: 'Persisted incident analysis and graph evidence',
      output: 'Evidence, timeline, hypotheses, uncertainty, and narrative',
      implementation: 'aegis/investigation/ · GET /api/v1/incidents/{id}/investigation',
      docs: 'https://github.com/jokepool710/AEGIS-X/blob/main/docs/PHASE4_ARCHITECTURE.md',
    },
    orchestration: {
      title: 'Coordinate investigation work',
      purpose: 'Represent acquisition tasks and dependencies in a directed acyclic graph. The current case API does not expose a live task queue.',
      input: 'Investigation result and registered safe tools',
      output: 'Task plan, acquisition outcome, and ledger integrity result',
      implementation: 'aegis/orchestration/ · aegis/workflow/case.py',
      docs: 'https://github.com/jokepool710/AEGIS-X/blob/main/docs/PHASE5_ARCHITECTURE.md',
    },
    response: {
      title: 'Record approval before execution',
      purpose: 'Persist analyst approval or rejection separately from action execution. The current executor is explicitly a safe simulator.',
      input: 'Response plan, action, and approval request',
      output: 'Decision record and simulated execution outcome',
      implementation: 'aegis/response/ · /api/v1/response',
      docs: 'https://github.com/jokepool710/AEGIS-X/blob/main/docs/PHASE7_ARCHITECTURE.md',
    },
    provenance: {
      title: 'Verify evidence records',
      purpose: 'Store evidence references in a hash-linked chain and report the integrity of those records. A valid chain does not prove the underlying claim.',
      input: 'Case evidence bundle and prior provenance record',
      output: 'Record hashes, previous-record links, and verification state',
      implementation: 'aegis/workflow/provenance.py · GET /api/v1/cases/{id}/provenance',
      docs: 'https://github.com/jokepool710/AEGIS-X/blob/main/docs/PHASE6_ARCHITECTURE.md',
    },
  };

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function initTheme() {
    const root = document.documentElement;
    let preference = 'dark';
    try {
      preference = localStorage.getItem('aegis-theme') || 'dark';
    } catch (_) {}
    root.dataset.theme = preference === 'light' ? 'light' : 'dark';
    const button = document.querySelector('[data-theme-toggle]');
    if (!button) return;
    const update = () => {
      const light = root.dataset.theme === 'light';
      button.setAttribute('aria-label', `Switch to ${light ? 'dark' : 'light'} appearance`);
      button.setAttribute('title', `Switch to ${light ? 'dark' : 'light'} appearance`);
    };
    button.addEventListener('click', () => {
      root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
      try { localStorage.setItem('aegis-theme', root.dataset.theme); } catch (_) {}
      update();
    });
    update();
  }

  function initHeader() {
    const header = document.getElementById('navbar');
    if (!header) return;
    let queued = false;
    const onScroll = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        header.classList.toggle('scrolled', window.scrollY > 8);
        queued = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    const menu = document.querySelector('.mobile-menu');
    menu?.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => { menu.open = false; });
    });
  }

  function initArchitecture() {
    const nodes = document.querySelectorAll('.architecture-node[data-stage]');
    if (!nodes.length) return;
    const elements = {
      kicker: document.getElementById('detailKicker'),
      title: document.getElementById('detailTitle'),
      purpose: document.getElementById('detailPurpose'),
      input: document.getElementById('detailInput'),
      output: document.getElementById('detailOutput'),
      implementation: document.getElementById('detailImplementation'),
      docs: document.getElementById('detailDocs'),
    };
    nodes.forEach((node, index) => {
      node.addEventListener('click', () => {
        const detail = architecture[node.dataset.stage];
        if (!detail) return;
        nodes.forEach((item) => {
          const selected = item === node;
          item.classList.toggle('selected', selected);
          item.setAttribute('aria-pressed', String(selected));
        });
        elements.kicker.textContent = `STAGE ${String(index + 1).padStart(2, '0')} · ${node.querySelector('strong').textContent.toUpperCase()}`;
        elements.title.textContent = detail.title;
        elements.purpose.textContent = detail.purpose;
        elements.input.textContent = detail.input;
        elements.output.textContent = detail.output;
        elements.implementation.textContent = detail.implementation;
        elements.docs.href = detail.docs;
      });
    });
  }

  function initScrollReveal() {
    if (reduceMotion.matches || !('IntersectionObserver' in window)) return;
    const groups = ['.capability', '.architecture-node', '.architecture-detail', '.research-status', '.stack-group'];
    const targets = groups.flatMap((selector) => {
      const stagger = selector === '.architecture-node' ? 4 : 3;
      return [...document.querySelectorAll(selector)].map((element, index) => {
        element.classList.add('motion-reveal');
        element.style.setProperty('--reveal-delay', `${(index % stagger) * 55}ms`);
        return element;
      });
    });
    if (!targets.length) return;

    document.documentElement.classList.add('motion-ready');
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-in-view');
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -5% 0px' });
    targets.forEach((element) => observer.observe(element));

    reduceMotion.addEventListener?.('change', (event) => {
      if (!event.matches) return;
      observer.disconnect();
      document.documentElement.classList.remove('motion-ready');
    });
    window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
  }

  function initPipeline() {
    const visual = document.getElementById('heroPipeline');
    const marker = document.getElementById('flowMarker');
    const nodes = [...document.querySelectorAll('[data-pipeline-stage]')];
    if (!visual || !marker || nodes.length < 6 || reduceMotion.matches) return;

    const order = [0, 1, 3, 2, 4, 5];
    const positions = {
      0: ['27%', '15%'], 1: ['73%', '15%'], 3: ['73%', '45%'],
      2: ['27%', '45%'], 4: ['27%', '75%'], 5: ['73%', '75%'],
    };
    let active = true;
    let visible = true;
    let timer = null;
    let index = -1;
    let observer = null;

    const advance = () => {
      if (!active || !visible || document.visibilityState !== 'visible') return;
      index = (index + 1) % order.length;
      const stage = order[index];
      nodes.forEach((node) => node.classList.toggle('is-active', Number(node.dataset.pipelineStage) === stage));
      marker.style.left = positions[stage][0];
      marker.style.top = positions[stage][1];
      marker.classList.add('is-visible');
      timer = window.setTimeout(advance, 1550);
    };
    const stop = () => {
      window.clearTimeout(timer);
      timer = null;
      marker.classList.remove('is-visible');
      nodes.forEach((node) => node.classList.remove('is-active'));
    };
    const sync = () => {
      if (active && visible && document.visibilityState === 'visible') {
        if (timer === null) { index = -1; advance(); }
      } else stop();
    };
    observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      sync();
    }, { threshold: 0.1 });
    observer.observe(visual);
    document.addEventListener('visibilitychange', sync);
    reduceMotion.addEventListener?.('change', (event) => {
      if (event.matches) { active = false; stop(); }
    });
    window.addEventListener('pagehide', () => {
      active = false;
      stop();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', sync);
    }, { once: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initHeader();
    initArchitecture();
    initScrollReveal();
    initPipeline();
  }, { once: true });
})();

