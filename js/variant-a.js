/* Version A (?ui=a): the cluttered interface. Same app, but
   - many more menus (most items do nothing, like the original's decoys), plus a "Tool settings" menu where
     every tool has its own submenu (Colour…, Size…, Opacity…, Flow…, Behaviour…);
   - tool options live in a tabbed settings dropdown on each tool instead of the options bar;
   - a two-column toolbar with bigger icons, sorted by kind then name, in which every button is a real tool;
   - no right panel: Task, Layers, History and Colour are floating windows (Window menu).
   Patches MP.UI before the app is built; does nothing in the other versions. */
(function (MP) {
  'use strict';
  if (MP.UI_VARIANT !== 'a') return;
  const U = MP.U, el = U.el, UI = MP.UI, P = UI.prototype;
  const $ = (s) => document.querySelector(s);
  const orig = { menus: P.menus, buildPanels: P.buildPanels, refreshOptions: P.refreshOptions, togglePanels: P.togglePanels };

  // which settings live on which tab of the tool dropdown
  const TABS = [
    ['colour', 'Colour', []],
    ['size', 'Size', ['size', 'hardness', 'pressureSize']],
    ['opacity', 'Opacity', ['opacity']],
    ['flow', 'Flow', ['flow', 'strength', 'smoothing', 'tilt']],
    ['behaviour', 'Behaviour', ['tolerance', 'contiguous', 'grow', 'sample', 'aligned', 'returnAfter', 'gtype', 'gmode', 'style']],
  ];
  const COLOR_TOOLS = new Set(['pencil', 'pen', 'brush', 'airbrush', 'marker', 'bucket', 'gradient', 'line', 'rect', 'ellipse']);
  const tabsFor = (id) => {
    const o = MP.app.opt(id);
    return TABS.filter(([k, , keys]) => (k === 'colour' ? COLOR_TOOLS.has(id) : keys.some((x) => o[x] !== undefined)));
  };
  const WIN_DEFAULTS = { task: { open: true, w: 290 }, layers: { open: false, w: 260 }, history: { open: false, w: 240 }, color: { open: false, w: 250 } };
  const WIN_TITLES = { task: 'Task', layers: 'Layers', history: 'History', color: 'Colour' };

  /* ======================= menus: many more of them ======================= */
  P.menus = function () {
    const a = this.app, menus = orig.menus.call(this);
    const dz = (menu) => (label, key) => ({ label, key, act: () => this.clutterClick(menu + '>' + label) });
    const d = (menu, labels) => labels.map((l) => (l === '-' ? { sep: 1 } : Array.isArray(l) ? dz(menu)(l[0], l[1]) : dz(menu)(l)));
    const sub = (menu, label, labels) => ({ label, submenu: d(menu, labels) });

    // Window: real windows first, then Tool settings dropdown, then the decoys
    const win = menus.find((m) => m.id === 'window');
    if (win) {
      win.items = [
        ...Object.keys(WIN_TITLES).map((id) => ({ label: WIN_TITLES[id], act: () => this.toggleWin(id, 'menu') })),
        { label: 'Tool settings…', act: () => this.openToolSettings(null, 'menu') },
        { sep: 1 }, ...win.items,
      ];
    }
    // Layer: a way to the Layers window
    const layer = menus.find((m) => m.id === 'layer');
    if (layer) layer.items.unshift({ label: 'Layers window', act: () => this.toggleWin('layers', 'menu') }, { sep: 1 });

    // every tool gets a settings submenu, one entry per tab of its dialog
    const toolSettings = {
      id: 'toolsettings', label: 'Tool settings',
      items: MP.CLUSTERS.map((c) => ({
        label: c.name,
        submenu: c.tools.map((t) => ({
          label: MP.TOOLS[t].name, icon: MP.TOOLS[t].icon,
          submenu: tabsFor(t).map(([k, name]) => ({ label: name + '…', act: () => { a.selectTool(t, 'menu', { menuPath: 'toolsettings>' + t }); this.openToolSettings(k, 'menu'); } }))
            .concat(tabsFor(t).length ? [] : [{ label: 'Settings…', act: () => { a.selectTool(t, 'menu'); this.openToolSettings(null, 'menu'); } }]),
        })),
      })),
    };
    const extra = [
      { id: 'type', label: 'Type', items: [...d('type', ['Add text', 'Text on path', '-']), sub('type', 'Font', ['Sans', 'Serif', 'Mono', 'Handwriting', 'More fonts…']), sub('type', 'Size', ['8 pt', '12 pt', '18 pt', '24 pt', '36 pt', '72 pt']), sub('type', 'Align', ['Left', 'Centre', 'Right', 'Justify']), ...d('type', ['-', 'Convert to shape', 'Warp text…', 'Spell check…'])] },
      { id: 'arrange', label: 'Arrange', items: [sub('arrange', 'Align', ['Left edges', 'Horizontal centres', 'Right edges', 'Top edges', 'Vertical centres', 'Bottom edges']), sub('arrange', 'Distribute', ['Horizontally', 'Vertically', 'Spacing…']), ...d('arrange', ['-', 'Bring to front', 'Bring forward', 'Send backward', 'Send to back', '-', 'Group', 'Ungroup', 'Lock', 'Unlock all'])] },
      { id: 'effects', label: 'Effects', items: [sub('effects', 'Shadow', ['Drop shadow…', 'Inner shadow…', 'Long shadow…']), sub('effects', 'Glow', ['Outer glow…', 'Inner glow…', 'Neon…']), sub('effects', 'Texture', ['Paper…', 'Canvas…', 'Grain…', 'Halftone…']), sub('effects', 'Light', ['Lens flare…', 'Lighting effects…', 'Vignette…']), ...d('effects', ['-', 'Effect gallery…', 'Repeat last effect'])] },
      { id: '3d', label: '3D', items: [sub('3d', 'New 3D layer from', ['Layer', 'Selection', 'Depth map…', 'Preset mesh']), ...d('3d', ['Extrude…', 'Bevel…', 'Rotate in 3D', '-', 'Render', 'Render settings…'])] },
      { id: 'animation', label: 'Animation', items: [...d('animation', ['Timeline', 'Onion skin', '-', 'New frame', 'Duplicate frame', 'Delete frame', '-']), sub('animation', 'Playback', ['Play', 'Loop', 'Ping-pong', 'Frame rate…']), sub('animation', 'Export', ['GIF…', 'Video…', 'Sprite sheet…'])] },
      { id: 'plugins', label: 'Plugins', items: [...d('plugins', ['Browse plugins…', 'Manage plugins…', '-']), sub('plugins', 'Installed', ['Auto colour', 'Line smoother', 'Pattern maker', 'Comic panels']), ...d('plugins', ['-', 'Developer console'])] },
      { id: 'share', label: 'Share', items: [...d('share', ['Copy link', 'Invite…', '-']), sub('share', 'Publish to', ['Gallery', 'Portfolio', 'Social…']), ...d('share', ['-', 'Export for web…', 'Print…'])] },
    ];
    // scatter the extra menus between the existing ones, and put Tool settings right after Tools
    const out = [];
    menus.forEach((m, i) => {
      out.push(m);
      if (m.id === 'tools') out.push(toolSettings);
      if (extra[i]) out.push(extra[i]);
    });
    return out;
  };

  /* ======================= toolbar: scattered two filled columns, no dividers, per-tool dropdown ======================= */
  // Fixed scattered mix of all 19 tools + 5 utility actions (24 tiles = 12 full rows of 2, no same-group neighbours).
  const SCATTERED = [
    'bucket', 'rectselect',
    'line', 'brush',
    'zoomOut', 'eraser',
    'marker', 'eyedropper',
    'transform', 'undo',
    'clone', 'ellipse',
    'pencil', 'gradient',
    'fit', 'lasso',
    'smudge', 'airbrush',
    'rect', 'zoomIn',
    'colorpicker', 'move',
    'pen', 'redo',
  ];
  const UTIL_ITEMS = {
    undo: ['M9 14L4 9l5-5 M4 9h11a5 5 0 010 10h-3', 'Undo (Ctrl+Z)', (a) => a.undo('button')],
    redo: ['M15 14l5-5-5-5 M20 9H9a5 5 0 000 10h3', 'Redo (Ctrl+Shift+Z)', (a) => a.redo('button')],
    zoomIn: ['M11 4a7 7 0 100 14 7 7 0 000-14z M21 21l-5-5 M8 11h6 M11 8v6', 'Zoom in (+)', (a) => a.zoomStep(1.25, 'button')],
    zoomOut: ['M11 4a7 7 0 100 14 7 7 0 000-14z M21 21l-5-5 M8 11h6', 'Zoom out (−)', (a) => a.zoomStep(0.8, 'button')],
    fit: ['M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5', 'Fit to window (0)', (a) => a.zoomFit('button')],
  };

  P.buildToolbar = function () {
    const tb = $('#toolbar'), app = this.app;
    tb.innerHTML = '';
    tb.classList.add('two-col');
    this.toolBtns = {};
    this.toolTiles = {};
    for (const key of SCATTERED) {
      if (UTIL_ITEMS[key]) {
        const [icon, title, fn] = UTIL_ITEMS[key];
        tb.append(el('button', { class: 'tb-btn big-util', title, onclick: () => fn(app) }, U.svgIcon(icon, 20)));
        continue;
      }
      const m = MP.TOOLS[key];
      const tile = el('div', { class: 'tool-tile', dataset: { tool: key } });
      const b = el('button', { class: 'tool-btn big', title: `${m.name} (${m.key.toUpperCase()}) — click again or press ▾ for settings`, dataset: { tool: key } }, U.svgIcon(m.icon, 24));
      const caret = el('button', { class: 'tool-caret', title: `${m.name} settings`, 'aria-label': `${m.name} settings`, 'aria-haspopup': 'true', 'aria-expanded': 'false' }, '▾');
      b.addEventListener('click', (e) => {
        if (e.detail >= 2) return;   // handled by dblclick
        if (app.toolId === key) this.toggleToolSettings(key, 'toolbar_active');
        else app.selectTool(key, 'toolbar', { clientX: e.clientX, clientY: e.clientY });
      });
      b.addEventListener('dblclick', () => this.openToolSettings(null, 'double_click', key));
      caret.addEventListener('click', (e) => { e.stopPropagation(); this.toggleToolSettings(key, 'tool_dropdown'); });
      tile.addEventListener('contextmenu', (e) => { e.preventDefault(); this.openToolSettings(null, 'right_click', key); });
      tile.append(b, caret);
      tb.append(tile);
      this.toolBtns[key] = b;
      this.toolTiles[key] = tile;
    }
    const sw = el('div', { class: 'swatches' });
    this.fgBtn = el('button', { class: 'swatch-btn fg', title: 'Foreground color (click to edit)', onclick: () => this.openColorPicker({ which: 'fg', trigger: 'swatch' }) });
    this.bgBtn = el('button', { class: 'swatch-btn bg', title: 'Background color (click to edit)', onclick: () => this.openColorPicker({ which: 'bg', trigger: 'swatch' }) });
    sw.append(this.bgBtn, this.fgBtn,
      el('button', { class: 'mini swap', title: 'Swap colors (X)', onclick: () => app.swapColors('button') }, '⇄'),
      el('button', { class: 'mini reset', title: 'Default colors (D)', onclick: () => app.resetColors('button') }, '◩'));
    tb.append(sw);

    // reusable per-tool settings dropdown anchored next to the tool button
    if (this.toolDD) this.toolDD.remove();
    this.toolDD = el('div', { id: 'tool-dd', class: 'tool-dd hidden' });
    document.body.append(this.toolDD);
    if (!this._toolDDEvents) {
      this._toolDDEvents = true;
      document.addEventListener('pointerdown', (e) => {
        if (!this.toolDDOpen) return;
        if (e.target.closest('#tool-dd') || e.target.closest('#popover') || e.target.closest('.tool-tile') || e.target.closest('.ob-dd-trigger')) return;
        this.closeToolSettings('outside');
      }, true);
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.toolDDOpen && !this.modalOpen && !this.popover) this.closeToolSettings('escape');
      });
      window.addEventListener('resize', () => { if (this.toolDDOpen) this.positionToolDD(); });
      tb.addEventListener('scroll', () => { if (this.toolDDOpen) this.positionToolDD(); });
    }
    this.refreshToolbar();
  };
  P.refreshToolbar = function () {
    if (!this.toolBtns) return;
    for (const t in this.toolBtns) {
      const on = t === this.app.toolId;
      this.toolBtns[t].classList.toggle('active', on);
      this.toolTiles[t].classList.toggle('active', on);
    }
    this.fgBtn.style.background = this.app.colors.fg;
    this.bgBtn.style.background = this.app.colors.bg;
    if (this.toolDDOpen && this.toolDDOpen.tool !== this.app.toolId) this.closeToolSettings('tool_switch');
  };

  /* ======================= options bar: settings moved into each tool's dropdown ======================= */
  P.refreshOptions = function () {
    orig.refreshOptions.call(this);
    const bar = $('#optionsbar'), app = this.app, id = app.toolId, o = app.opt(id), specs = UI.OPT_SPECS;
    bar.querySelectorAll('.ob-ctl').forEach((n) => n.remove());
    const parts = [];
    for (const k of ['size', 'opacity', 'flow', 'hardness', 'strength', 'tolerance']) {
      if (o[k] === undefined) continue;
      parts.push(`${specs[k].label} ${specs[k].pct ? Math.round(o[k] * 100) + '%' : Math.round(o[k]) + (specs[k].unit || '')}`);
    }
    const tool = bar.querySelector('.ob-tool');
    const btn = el('button', { class: 'ob-btn ob-dd-trigger', onclick: () => this.toggleToolSettings(app.toolId, 'optionsbar') }, 'Tool settings ▾');
    const sum = parts.length ? el('button', { class: 'ob-summary ob-dd-trigger', title: 'Open tool settings dropdown', onclick: () => this.toggleToolSettings(app.toolId, 'optionsbar_summary') }, parts.join(' · ')) : null;
    tool.after(btn);
    if (sum) btn.after(sum);
    if (this.toolDDOpen && !this._skipDDRefresh) this.renderToolSettings();
  };

  /* ======================= floating windows instead of the right panel ======================= */
  P.buildPanels = function () {
    orig.buildPanels.call(this);
    this.wins = this.wins || {};
    const saved = U.store.get('mpA.windows', {});
    const make = (id, body) => {
      const st = { ...WIN_DEFAULTS[id], ...(saved[id] || {}) };
      const head = el('div', { class: 'fw-head' }, el('span', { class: 'fw-title' }, WIN_TITLES[id]),
        el('button', { class: 'fw-x', title: 'Close', onclick: () => this.toggleWin(id, 'close_button', false) }, '×'));
      const w = el('section', { class: 'fwin' + (st.open ? '' : ' hidden'), id: 'win-' + id, style: { width: st.w + 'px' } }, head, body);
      $('#stage').append(w);
      this.wins[id] = { el: w, open: !!st.open, x: st.x, y: st.y };
      this.dragWin(id, head);
      if (st.open) requestAnimationFrame(() => this.placeWin(id));
    };
    for (const [id, body] of [['task', this.taskBody], ['layers', this.layersBody], ['history', this.historyBody], ['color', this.colorBody]]) make(id, body);
    $('#panels').innerHTML = '';
    if (MP.NO_TASKS) { this.wins.task.el.classList.add('hidden'); this.wins.task.open = false; this.wins.task.disabled = true; }
  };
  P.saveWins = function () {
    const out = {};
    for (const id in this.wins) { const w = this.wins[id]; out[id] = w.auto ? { open: w.open } : { open: w.open, x: w.x, y: w.y }; }
    U.store.set('mpA.windows', out);
  };
  P.placeWin = function (id) {
    const w = this.wins[id], st = $('#stage').getBoundingClientRect();
    if (w.x == null || w.auto) {   // not moved by hand yet: stack below the other windows on the right edge
      let y = 12;
      for (const o in this.wins) {
        const ow = this.wins[o];
        if (o !== id && ow.open && ow.auto && !ow.el.classList.contains('hidden')) y = Math.max(y, ow.y + ow.el.offsetHeight + 10);
      }
      w.auto = true;
      w.x = st.width - w.el.offsetWidth - 12;
      w.y = y;
    }
    w.x = U.clamp(w.x, 0, Math.max(0, st.width - 60));
    w.y = U.clamp(w.y, 0, Math.max(0, st.height - 40));
    w.el.style.left = w.x + 'px';
    w.el.style.top = w.y + 'px';
  };
  P.toggleWin = function (id, method, force) {
    const w = this.wins[id];
    if (!w || w.disabled) { if (id === 'task') this.toast('No tasks in this mode'); return; }
    const open = force === undefined ? !w.open : force;
    if (open === w.open) { if (open) this.raiseWin(id); return; }
    w.open = open;
    w.el.classList.toggle('hidden', !open);
    if (open) { w.x = w.auto ? null : w.x; this.placeWin(id); this.raiseWin(id); }
    this.saveWins();
    this.app.logEvent('panel_toggle', { panel: 'window_' + id, open, method });
  };
  P.raiseWin = function (id) {
    this._z = (this._z || 20) + 1;
    this.wins[id].el.style.zIndex = this._z;
  };
  P.dragWin = function (id, head) {
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.fw-x')) return;
      const w = this.wins[id], sx = e.clientX, sy = e.clientY, x0 = w.x || 0, y0 = w.y || 0;
      this.raiseWin(id);
      try { head.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
      const mv = (ev) => { w.auto = false; w.x = x0 + ev.clientX - sx; w.y = y0 + ev.clientY - sy; this.placeWin(id); };
      const up = () => { head.removeEventListener('pointermove', mv); head.removeEventListener('pointerup', up); this.saveWins(); };
      head.addEventListener('pointermove', mv);
      head.addEventListener('pointerup', up);
    });
    this.wins[id].el.addEventListener('pointerdown', () => this.raiseWin(id));
  };
  // Tab (and View → Toggle side panels) hides or shows every open window
  P.togglePanels = function () {
    this._hiddenAll = !this._hiddenAll;
    for (const id in this.wins) this.wins[id].el.classList.toggle('hidden', this._hiddenAll || !this.wins[id].open);
    this.app.logEvent('panels_toggle', { visible: !this._hiddenAll });
  };

  /* ======================= per-tool settings dropdown ======================= */
  P.toggleToolSettings = function (toolId, trigger) {
    const id = toolId || this.app.toolId;
    if (this.toolDDOpen && this.toolDDOpen.tool === id) { this.closeToolSettings('toggle'); return; }
    this.openToolSettings(null, trigger, id);
  };
  P.openToolSettings = function (tab, trigger, toolId) {
    const id = toolId || this.app.toolId;
    if (id !== this.app.toolId) this.app.selectTool(id, 'toolbar');
    if (this.openMenu) this.closeMenu(null);
    if (this.toolDDOpen && this.toolDDOpen.tool !== id) this.closeToolSettings('switch');
    const tabs = tabsFor(id);
    if (tab && tabs.some(([k]) => k === tab)) this.toolTab = tab;
    if (!this.toolDDOpen) {
      this.toolDDOpen = { tool: id, t: this.trackOpen('tool_settings:' + id, trigger) };
      this.app.logEvent('menu_open', { menu: 'tool_settings', trigger, tab: tab || null, tool: id });
    }
    this.renderToolSettings();
    this.toolDD.classList.remove('hidden');
    for (const t in this.toolTiles) {
      const open = t === id;
      this.toolTiles[t].classList.toggle('dd-open', open);
      this.toolTiles[t].querySelector('.tool-caret').setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    this.positionToolDD();
  };
  P.closeToolSettings = function (reason) {
    if (!this.toolDDOpen) return;
    const prev = this.toolDDOpen;
    this.toolDDOpen = null;
    this.toolDD.classList.add('hidden');
    for (const t in this.toolTiles) {
      this.toolTiles[t].classList.remove('dd-open');
      this.toolTiles[t].querySelector('.tool-caret').setAttribute('aria-expanded', 'false');
    }
    this.logClose(prev.t, reason || null);
  };
  P.positionToolDD = function () {
    if (!this.toolDDOpen || !this.toolDD) return;
    const tile = this.toolTiles[this.toolDDOpen.tool], tb = $('#toolbar'), dd = this.toolDD;
    if (!tile) return;
    tile.scrollIntoView({ block: 'nearest' });
    const r = tile.getBoundingClientRect(), tbr = tb.getBoundingClientRect();
    const w = dd.offsetWidth || 320, h = dd.offsetHeight || 200;
    const left = Math.min(tbr.right + 8, Math.max(6, window.innerWidth - w - 8));
    const top = U.clamp(r.top, 36, Math.max(36, window.innerHeight - h - 8));
    dd.style.left = left + 'px';
    dd.style.top = top + 'px';
    const arrow = dd.querySelector('.td-arrow');
    if (arrow) arrow.style.top = U.clamp(r.top + r.height / 2 - top, 16, Math.max(16, h - 16)) + 'px';
  };
  P.renderToolSettings = function () {
    const app = this.app, id = app.toolId, m = MP.TOOLS[id], o = app.opt(id), dd = this.toolDD;
    dd.innerHTML = '';
    dd.append(el('div', { class: 'td-arrow' }));
    dd.append(el('div', { class: 'td-head' },
      el('span', { class: 'td-title' }, U.svgIcon(m.icon, 16), el('span', {}, m.name + ' settings')),
      el('button', { class: 'fw-x', title: 'Close', onclick: () => this.closeToolSettings('close_button') }, '×')));
    const body = el('div', { class: 'pn-body fw-tool' });
    const tabs = tabsFor(id);
    if (!tabs.length) {
      body.append(el('p', { class: 'muted', style: { margin: 0 } }, `${m.name} has no settings.`));
    } else {
      if (!tabs.some(([k]) => k === this.toolTab)) this.toolTab = tabs[0][0];
      body.append(el('div', { class: 'seg fw-tabs' }, tabs.map(([k, name]) => el('button', { class: k === this.toolTab ? 'on' : '', onclick: () => { this.toolTab = k; this.renderToolSettings(); this.positionToolDD(); app.logEvent('tool_settings_tab', { tool: id, tab: k }); } }, name))));
      const pane = el('div', { class: 'fw-pane' });
      if (this.toolTab === 'colour') {
        const hex = el('input', { class: 'hex', type: 'text', value: app.colors.fg, spellcheck: false });
        hex.addEventListener('change', () => { if (U.isHex(hex.value)) app.setColor('fg', U.normHex(hex.value), 'tool_settings_hex'); else hex.value = app.colors.fg; });
        pane.append(
          el('div', { class: 'row' }, el('button', { class: 'big-swatch swatch-btn', style: { background: app.colors.fg }, title: 'Open the colour picker', onclick: () => this.openColorPicker({ which: 'fg', trigger: 'tool_settings' }) }), hex,
            el('button', { class: 'ob-btn', onclick: () => this.openColorPicker({ which: 'fg', trigger: 'tool_settings' }) }, 'Picker…')),
          el('div', { class: 'palette' }, UI.PALETTE.map((c) => el('button', { class: 'pal', style: { background: c }, title: c, onclick: () => app.setColor('fg', c, 'tool_settings_palette') }))),
          el('div', { class: 'sub-lbl' }, 'Recent'),
          el('div', { class: 'palette recent' }, (this.recent || []).map((c) => el('button', { class: 'pal', style: { background: c }, title: c, onclick: () => app.setColor('fg', c, 'tool_settings_recent') }))));
      } else {
        const keys = TABS.find(([k]) => k === this.toolTab)[2].filter((k) => o[k] !== undefined);
        for (const k of keys) {
          const c = this.optControl(id, k, UI.OPT_SPECS[k], o[k]);
          c.querySelectorAll('input,select').forEach((x) => x.addEventListener('change', () => this.refreshOptionsSummary()));
          c.querySelectorAll('input[type=range]').forEach((x) => x.addEventListener('input', () => this.refreshOptionsSummary()));
          pane.append(c);
        }
      }
      body.append(pane);
    }
    dd.append(body);
  };
  // keep the options bar summary in step while a dropdown slider moves, without rebuilding the dropdown
  P.refreshOptionsSummary = function () {
    clearTimeout(this._sumT);
    this._sumT = setTimeout(() => { this._skipDDRefresh = true; this.refreshOptions(); this._skipDDRefresh = false; }, 60);
  };
  // the colour tab follows colour changes
  const refreshColor = P.refreshColor;
  P.refreshColor = function () {
    refreshColor.call(this);
    if (this.toolDDOpen && this.toolTab === 'colour') this.renderToolSettings();
  };
})(window.MP);
