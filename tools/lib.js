'use strict';
const fs = require('fs');
const path = require('path');

function loadMP() {
  global.window = global.window || {};
  const root = path.join(__dirname, '..', 'js');
  for (const f of ['util.js', 'tools-def.js', 'gru.js', 'predictors.js', 'tasks.js']) {
    (0, eval)(fs.readFileSync(path.join(root, f), 'utf8'));
  }
  return global.window.MP;
}

function rng(seed) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.normal = () => {
    let u = 0, v = 0;
    while (!u) u = r();
    while (!v) v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  r.uniform = (lo, hi) => lo + (hi - lo) * r();
  r.int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  r.pick = (weights) => {
    const entries = Object.entries(weights).filter(([, w]) => w > 0);
    if (!entries.length) return null;
    let x = r() * entries.reduce((s, [, w]) => s + w, 0);
    for (const [k, w] of entries) { x -= w; if (x <= 0) return k; }
    return entries[entries.length - 1][0];
  };
  r.poisson = (lambda) => {
    const L = Math.exp(-lambda);
    let k = 0, p = 1;
    do { k++; p *= r(); } while (p > L);
    return k - 1;
  };
  return r;
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const quantile = (a, q) => { const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };

function phi(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

function ranks(a) {
  const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
  const r = new Array(a.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}

function wilcoxon(x, y) {
  const d = x.map((v, i) => v - y[i]).filter((v) => v !== 0);
  const n = d.length;
  if (!n) return { V: 0, z: 0, p: 1, n: 0 };
  const r = ranks(d.map(Math.abs));
  const Wp = d.reduce((s, v, i) => s + (v > 0 ? r[i] : 0), 0);
  const mu = (n * (n + 1)) / 4;
  const counts = {};
  r.forEach((v) => { counts[v] = (counts[v] || 0) + 1; });
  const tie = Object.values(counts).reduce((s, t) => s + (t ** 3 - t), 0) / 48;
  const sigma = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24 - tie);
  const z = (Wp - mu - Math.sign(Wp - mu) * 0.5) / sigma;
  return { V: Wp, z, p: Math.min(1, 2 * (1 - phi(Math.abs(z)))), n, r: Math.abs(z) / Math.sqrt(n) };
}

function friedman(rows) {
  const n = rows.length, k = rows[0].length;
  const R = new Array(k).fill(0);
  for (const row of rows) ranks(row).forEach((v, j) => { R[j] += v; });
  const chi2 = (12 / (n * k * (k + 1))) * R.reduce((s, x) => s + x * x, 0) - 3 * n * (k + 1);
  const df = k - 1;
  const z = (Math.cbrt(chi2 / df) - (1 - 2 / (9 * df))) / Math.sqrt(2 / (9 * df));
  return { chi2, df, p: 1 - phi(z), W: chi2 / (n * (k - 1)) };
}

function holm(ps) {
  const order = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(ps.length);
  let run = 0;
  order.forEach(([p, i], j) => { run = Math.max(run, Math.min(1, (ps.length - j) * p)); out[i] = run; });
  return out;
}

function bootCI(a, r, B = 5000, alpha = 0.05) {
  const ms = [];
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[Math.floor(r() * a.length)];
    ms.push(s / a.length);
  }
  return [quantile(ms, alpha / 2), quantile(ms, 1 - alpha / 2)];
}

const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJSON = (p, v, pretty = true) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, pretty ? 2 : 0) + '\n'); };

module.exports = { loadMP, rng, mean, sd, median, quantile, wilcoxon, friedman, holm, bootCI, readJSON, writeJSON, ranks };
