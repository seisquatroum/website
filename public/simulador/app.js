(function () {
  'use strict';

  const DATA = window.STUDIO_DATA;
  const Acoustics = window.StudioAcoustics;
  const { createRenderer } = window.StudioRenderer;
  const I18n = window.SimI18n;
  const tr = (key) => I18n ? I18n.t(key) : key;

  function displayPointName(pt) {
    if (!I18n || I18n.getLocale() !== 'en') return pt.name;
    if (pt.name === 'Bateria') return tr('drums');
    if (pt.name === 'TX408 Esq.') return tr('topLeft');
    if (pt.name === 'TX408 Dir.') return tr('topRight');
    if (pt.name.startsWith('Músico ')) {
      return `${tr('musicianPrefix')} ${pt.name.slice('Músico '.length)}`;
    }
    return pt.name;
  }

  const $ = id => document.getElementById(id);

  const MUSICIAN_SPOTS = [
    [0.50, 0.00],
    [0.20, 0.55],
    [1.20, 0.05],
    [0.55, -0.55],
    [1.35, 1.10],
    [-0.15, 0.15]
  ];

  function cloneDefaults() {
    return DATA.defaults.points.map(p => ({ ...p }));
  }

  const state = {
    points: cloneDefaults(),
    selectedPoint: 4, // Músico A by default
    selectedPanel: -1,
    panels: [],
    paths: [],
    metrics: null,
    stale: false,
    camera: {
      mode: 'orbit',
      yaw: 0.66,
      elevation: 0.64,
      zoom: 1,
      panX: 0,
      panY: 0
    }
  };

  const canvas = $('studio-canvas');
  const renderer = createRenderer(canvas);
  let rafId = 0;

  function requestDraw() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      renderer.render({
        points: state.points.map(p => ({ ...p, name: displayPointName(p) })),
        selectedPoint: state.selectedPoint,
        selectedPanel: state.selectedPanel,
        panels: state.panels,
        paths: state.paths,
        coveredFlags: state.metrics ? state.metrics.coveredFlags : null,
        stale: state.stale,
        camera: state.camera
      });
    });
  }

  function markStale() {
    state.stale = true;
    $('stale-badge').hidden = false;
  }

  function clearStale() {
    state.stale = false;
    $('stale-badge').hidden = true;
  }

  function runSimulation() {
    const btn = $('btn-simulate');
    btn.disabled = true;
    btn.textContent = tr('btnSimulating');

    setTimeout(() => {
      try {
        const paths = Acoustics.simulateReflections(state.points);
        const { panels, metrics } = Acoustics.optimizePanels(paths);
        state.paths = paths;
        state.panels = panels;
        state.metrics = metrics;
        state.selectedPanel = -1;
        clearStale();
        updateResultsUI();
        requestDraw();
      } finally {
        btn.disabled = false;
        btn.textContent = tr('btnSimulate');
      }
    }, 10);
  }

  function updateResultsUI() {
    const m = state.metrics;
    if (!m) {
      $('metric-score').textContent = '—';
      $('metric-breakdown').textContent = '—';
      $('metric-panels').textContent = '0 / 7';
      $('panels-tbody').innerHTML = '';
      return;
    }

    $('metric-score').textContent = `${Math.round(m.score * 100)}%`;
    $('metric-breakdown').textContent = `${Math.round(m.order1Score * 100)}% / ${Math.round(m.order2Score * 100)}%`;
    $('metric-panels').textContent = `${state.panels.length} / 7`;

    const wallDict = I18n ? I18n.dict().wallNames : DATA.wallNames;
    const tbody = $('panels-tbody');
    tbody.replaceChildren(...state.panels.map((p, idx) => {
      const trEl = document.createElement('tr');
      if (idx === state.selectedPanel) trEl.classList.add('selected');
      const tipo = p.kind === 'Wide' ? tr('panelWide') : tr('panelStandard');
      const wallName = (wallDict && wallDict[p.wall]) || DATA.wallNames[p.wall] || `${tr('wallPrefix')} ${p.wall + 1}`;
      trEl.innerHTML = `
        <td class="mono">${idx + 1}</td>
        <td>${tipo}</td>
        <td>${wallName}</td>
        <td class="mono">${p.along.toFixed(2)} m</td>
        <td class="mono">${p.height.toFixed(2)} m</td>
      `;
      trEl.addEventListener('click', () => {
        state.selectedPanel = state.selectedPanel === idx ? -1 : idx;
        updateResultsUI();
        requestDraw();
      });
      return trEl;
    }));
  }

  function updateSidebarUI() {
    const musicians = state.points
      .map((p, idx) => ({ p, idx }))
      .filter(item => item.p.kind === 'listener');
    const gear = state.points
      .map((p, idx) => ({ p, idx }))
      .filter(item => item.p.kind !== 'listener');

    $('musicians-count').textContent = `${musicians.length} / ${Acoustics.MAX_LISTENERS}`;
    $('btn-add-musician').disabled = musicians.length >= Acoustics.MAX_LISTENERS;

    const musiciansList = $('musicians-list');
    musiciansList.replaceChildren(...musicians.map(({ p, idx }) => {
      const row = document.createElement('div');
      row.className = 'point-row';
      const label = displayPointName(p);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'point-btn';
      btn.setAttribute('aria-selected', idx === state.selectedPoint ? 'true' : 'false');
      btn.innerHTML = `<span class="dot-badge" style="background:#cf5d87"></span><span>${label}</span>`;
      btn.addEventListener('click', () => selectPoint(idx));

      const rem = document.createElement('button');
      rem.type = 'button';
      rem.className = 'remove-btn';
      rem.title = `${tr('removePrefix')} ${label}`;
      rem.setAttribute('aria-label', `${tr('removePrefix')} ${label}`);
      rem.textContent = '×';
      rem.disabled = musicians.length <= 1;
      rem.addEventListener('click', () => removeMusician(idx));

      row.append(btn, rem);
      return row;
    }));

    const gearList = $('gear-list');
    gearList.replaceChildren(...gear.map(({ p, idx }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'point-btn';
      btn.setAttribute('aria-selected', idx === state.selectedPoint ? 'true' : 'false');
      const col = p.kind === 'sub' ? '#e8642a' : '#f4c14d';
      btn.innerHTML = `<span class="dot-badge" style="background:${col}"></span><span>${displayPointName(p)}</span>`;
      btn.addEventListener('click', () => selectPoint(idx));
      return btn;
    }));

    const sel = state.points[state.selectedPoint];
    if (!sel) return;
    $('sel-name').textContent = displayPointName(sel);
    $('input-x').value = sel.x.toFixed(2);
    $('input-y').value = sel.y.toFixed(2);
    $('input-z').value = sel.z.toFixed(2);

    const hasYaw = sel.kind === 'top' || sel.kind === 'sub';
    const hasTilt = sel.kind === 'top';
    $('orientation-controls').hidden = !hasYaw;
    if (hasYaw) {
      const yaw = Math.round(((sel.yaw % 360) + 360) % 360);
      $('input-yaw').value = yaw;
      $('range-yaw').value = Math.min(355, Math.round(yaw / 5) * 5);
    }
    $('tilt-block').hidden = !hasTilt;
    if (hasTilt) {
      const tilt = Math.round(sel.tilt || 0);
      $('input-tilt').value = tilt;
      $('range-tilt').value = tilt;
    }

    if (sel.kind === 'top') {
      $('sel-hint').textContent = tr('hintTop');
    } else if (sel.kind === 'sub') {
      $('sel-hint').textContent = tr('hintSub');
    } else {
      $('sel-hint').textContent = tr('hintMusician');
    }
  }

  function selectPoint(idx) {
    state.selectedPoint = idx;
    updateSidebarUI();
    requestDraw();
  }

  function addMusician() {
    const musicians = state.points.filter(p => p.kind === 'listener');
    if (musicians.length >= Acoustics.MAX_LISTENERS) return;

    const existing = new Set(state.points.map(p => p.name));
    let name = '';
    for (const letter of 'ABCDEF') {
      const candidate = `Músico ${letter}`;
      if (!existing.has(candidate)) {
        name = candidate;
        break;
      }
    }
    if (!name) name = `Músico ${musicians.length + 1}`;

    let spot = MUSICIAN_SPOTS.find(([x, y]) =>
      Acoustics.insideFloor(x, y) &&
      state.points.every(p => Math.hypot(x - p.x, y - p.y) > 0.25)
    );
    if (!spot) spot = [0.50, 0.00];

    state.points.push({
      name,
      kind: 'listener',
      x: spot[0],
      y: spot[1],
      z: 1.55,
      yaw: 0,
      tilt: 0,
      active: true
    });
    state.selectedPoint = state.points.length - 1;
    markStale();
    updateSidebarUI();
    requestDraw();
  }

  function removeMusician(idx) {
    const musicians = state.points.filter(p => p.kind === 'listener');
    if (musicians.length <= 1 || state.points[idx]?.kind !== 'listener') return;
    state.points.splice(idx, 1);
    if (state.selectedPoint >= state.points.length) {
      state.selectedPoint = state.points.length - 1;
    } else if (state.selectedPoint === idx) {
      state.selectedPoint = Math.max(0, idx - 1);
    }
    markStale();
    updateSidebarUI();
    requestDraw();
  }

  function setViewMode(mode) {
    state.camera.mode = mode;
    state.camera.zoom = 1;
    state.camera.panX = 0;
    state.camera.panY = 0;
    $('btn-orbit').setAttribute('aria-pressed', mode === 'orbit' ? 'true' : 'false');
    $('btn-plan').setAttribute('aria-pressed', mode === 'plan' ? 'true' : 'false');
    $('stage-hint').textContent = mode === 'orbit' ? tr('hintOrbit') : tr('hintPlan');
    requestDraw();
  }

  function zoomCamera(factor) {
    state.camera.zoom = Math.max(0.5, Math.min(4, state.camera.zoom * factor));
    requestDraw();
  }

  function fitCamera() {
    state.camera.zoom = 1;
    state.camera.panX = 0;
    state.camera.panY = 0;
    requestDraw();
  }

  // Coordinate & orientation inputs
  function applyCoordInputs() {
    const sel = state.points[state.selectedPoint];
    if (!sel) return;
    const x = parseFloat($('input-x').value);
    const y = parseFloat($('input-y').value);
    const z = parseFloat($('input-z').value);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const [cx, cy] = Acoustics.clampInsideFloor(x, y, sel.x, sel.y);
      sel.x = cx;
      sel.y = cy;
    }
    if (Number.isFinite(z)) {
      sel.z = Math.max(0.10, Math.min(2.90, z));
    }
    markStale();
    updateSidebarUI();
    requestDraw();
  }

  $('input-x').addEventListener('change', applyCoordInputs);
  $('input-y').addEventListener('change', applyCoordInputs);
  $('input-z').addEventListener('change', applyCoordInputs);

  function setYaw(val) {
    const sel = state.points[state.selectedPoint];
    if (!sel || (sel.kind !== 'top' && sel.kind !== 'sub')) return;
    const v = parseFloat(val);
    if (!Number.isFinite(v)) return;
    sel.yaw = ((v % 360) + 360) % 360;
    markStale();
    updateSidebarUI();
    requestDraw();
  }

  function setTilt(val) {
    const sel = state.points[state.selectedPoint];
    if (!sel || sel.kind !== 'top') return;
    const v = parseFloat(val);
    if (!Number.isFinite(v)) return;
    sel.tilt = Math.max(-45, Math.min(45, v));
    markStale();
    updateSidebarUI();
    requestDraw();
  }

  $('range-yaw').addEventListener('input', e => setYaw(e.target.value));
  $('input-yaw').addEventListener('change', e => setYaw(e.target.value));
  $('range-tilt').addEventListener('input', e => setTilt(e.target.value));
  $('input-tilt').addEventListener('change', e => setTilt(e.target.value));

  // Buttons
  $('btn-orbit').addEventListener('click', () => setViewMode('orbit'));
  $('btn-plan').addEventListener('click', () => setViewMode('plan'));
  $('btn-zoom-in').addEventListener('click', () => zoomCamera(1.2));
  $('btn-zoom-out').addEventListener('click', () => zoomCamera(1 / 1.2));
  $('btn-fit').addEventListener('click', fitCamera);
  $('btn-add-musician').addEventListener('click', addMusician);
  $('btn-simulate').addEventListener('click', runSimulation);
  $('btn-reset').addEventListener('click', () => {
    state.points = cloneDefaults();
    state.selectedPoint = 4;
    state.selectedPanel = -1;
    updateSidebarUI();
    runSimulation();
  });

  // Canvas pointer & touch interaction
  const activePointers = new Map();
  let dragState = null;
  let pinchDist = null;

  function canvasCoords(e) {
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    canvas.setPointerCapture(e.pointerId);
    const [sx, sy] = canvasCoords(e);
    activePointers.set(e.pointerId, { x: sx, y: sy });

    if (activePointers.size === 2) {
      const pts = [...activePointers.values()];
      pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      dragState = null;
      return;
    }

    const hitIdx = renderer.hitTestPoint(sx, sy);
    if (hitIdx >= 0) {
      state.selectedPoint = hitIdx;
      updateSidebarUI();
      requestDraw();
      dragState = { type: 'point', idx: hitIdx, lastX: sx, lastY: sy, moved: false };
    } else {
      dragState = { type: 'camera', lastX: sx, lastY: sy, pan: e.shiftKey || state.camera.mode === 'plan' };
    }
    canvas.classList.add('dragging');
  });

  canvas.addEventListener('pointermove', e => {
    const [sx, sy] = canvasCoords(e);
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: sx, y: sy });
    }

    if (activePointers.size === 2 && pinchDist !== null) {
      const pts = [...activePointers.values()];
      const newDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (newDist > 10 && pinchDist > 10) {
        zoomCamera(newDist / pinchDist);
        pinchDist = newDist;
      }
      return;
    }

    if (!dragState) {
      const hover = renderer.hitTestPoint(sx, sy) >= 0;
      canvas.classList.toggle('hover-point', hover);
      return;
    }

    const dx = sx - dragState.lastX;
    const dy = sy - dragState.lastY;
    dragState.lastX = sx;
    dragState.lastY = sy;

    if (dragState.type === 'point') {
      if (Math.hypot(dx, dy) > 0.2) dragState.moved = true;
      const [fx, fy] = renderer.screenDeltaToFloorDelta(dx, dy);
      const pt = state.points[dragState.idx];
      const [nx, ny] = Acoustics.clampInsideFloor(pt.x + fx, pt.y + fy, pt.x, pt.y);
      pt.x = nx;
      pt.y = ny;
      markStale();
      updateSidebarUI();
      requestDraw();
    } else if (dragState.type === 'camera') {
      if (dragState.pan || e.shiftKey) {
        state.camera.panX += dx;
        state.camera.panY += dy;
      } else {
        state.camera.yaw += dx * 0.008;
        state.camera.elevation = Math.max(0.14, Math.min(Math.PI / 2 - 0.03, state.camera.elevation + dy * 0.006));
      }
      requestDraw();
    }
  });

  function endPointer(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchDist = null;
    if (activePointers.size === 0) {
      dragState = null;
      canvas.classList.remove('dragging');
    }
  }

  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const clamped = Math.max(-120, Math.min(120, -e.deltaY));
    zoomCamera(Math.exp(clamped * 0.002));
  }, { passive: false });

  new ResizeObserver(requestDraw).observe(canvas);

  window.addEventListener('studio:localechange', () => {
    $('btn-simulate').textContent = tr('btnSimulate');
    $('stage-hint').textContent = state.camera.mode === 'orbit' ? tr('hintOrbit') : tr('hintPlan');
    updateSidebarUI();
    updateResultsUI();
    requestDraw();
  });

  // Boot
  $('btn-simulate').textContent = tr('btnSimulate');
  $('stage-hint').textContent = state.camera.mode === 'orbit' ? tr('hintOrbit') : tr('hintPlan');
  updateSidebarUI();
  runSimulation();
})();
