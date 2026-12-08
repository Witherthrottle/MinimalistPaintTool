/* Which interface version runs, and whether tasks are used.
   ?ui=a     version A: cluttered (more menus, scattered toolbar with per-tool settings dropdowns)
   ?ui=b     version B: simplified (no clutter, pen gestures, frequent setups panel)
   The choice from the URL (or Study → Interface version) is remembered in this browser.
   ?notasks  just draw: no sign-in, no task list, nothing logged. */
(function (MP) {
  'use strict';
  const KEY = 'mp.uiVariant';
  const VARIANTS = { a: 'Version A (cluttered)', b: 'Version B (simplified)' };
  const q = new URLSearchParams(location.search);
  let v = (q.get('ui') || '').toLowerCase();
  if (VARIANTS[v]) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  else { try { v = JSON.parse(localStorage.getItem(KEY)); } catch (e) { v = null; } }
  if (!VARIANTS[v]) v = 'a';

  MP.UI_VARIANT = v;
  MP.UI_VARIANTS = VARIANTS;
  MP.NO_TASKS = q.has('notasks');
  document.documentElement.dataset.ui = v;
  if (MP.NO_TASKS) document.documentElement.dataset.notasks = '';

  /* Switch version: reload with the new ?ui=, keeping the other URL options. */
  MP.setVariant = function (next, { noTasks = MP.NO_TASKS } = {}) {
    const p = new URLSearchParams(location.search);
    p.set('ui', next);
    if (noTasks) p.set('notasks', ''); else p.delete('notasks');
    location.search = p.toString().replace(/notasks=(&|$)/, 'notasks$1');
  };

  // Every log records which version produced it.
  window.addEventListener('DOMContentLoaded', () => {
    const L = MP.Logger && MP.Logger.prototype;
    if (!L || L._variantWrapped) return;
    const start = L.start;
    L.start = function (meta) { return start.call(this, { ...meta, uiVariant: MP.UI_VARIANT }); };
    L._variantWrapped = true;
  });
})(window.MP = window.MP || {});
