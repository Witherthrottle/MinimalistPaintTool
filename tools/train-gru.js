#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');

global.window = {};
const root = path.join(__dirname, '..', 'js');
for (const f of ['util.js', 'tools-def.js', 'gru.js', 'predictors.js']) {
  (0, eval)(fs.readFileSync(path.join(root, f), 'utf8'));
}
const MP = global.window.MP;
const GRU = MP.GRU;

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf('--' + name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return Number(v);
};
const epochs = opt('epochs', 40);
const hidden = opt('hidden', 24);
const lr = opt('lr', 0.01);
const seed = opt('seed', null);
if (seed != null) Math.random = require('./lib').rng(seed);
const [out, ...inputs] = args;
if (!out) {
  console.error('usage: node tools/train-gru.js <out.json|out.js> [session.json ...]');
  process.exit(1);
}

(async () => {
  let seqs = [];
  for (const f of inputs) {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const recs = Array.isArray(j) ? j : j.sessions || [j];
    for (const r of recs) seqs.push(...MP.sequencesFromRecord(r));
  }
  if (!seqs.length) { console.error('No tool_change sequences found.'); process.exit(1); }
  console.log(`Training on ${seqs.length} sequences, ${seqs.reduce((a, s) => a + s.inputs.length, 0)} switches`);
  const model = new GRU({ tools: MP.TOOL_IDS, featureNames: MP.FEATURES.names, hidden, meta: {} });
  await model.train(seqs, {
    epochs, lr,
    onProgress: (r) => console.log(`epoch ${r.epoch}  train ${r.trainLoss.toFixed(3)}  val ${r.valLoss.toFixed(3)}  top1 ${(r.top1 * 100).toFixed(1)}%  top3 ${(r.top3 * 100).toFixed(1)}%`),
  });
  const json = model.toJSON();
  const users = new Set();
  for (const f of inputs) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); for (const r of (Array.isArray(j) ? j : j.sessions || [j])) if (r.meta && r.meta.participantId) users.add(r.meta.participantId); }
  json.meta.label = users.size ? `Trained on ${users.size} participants` : `Trained on ${inputs.length} file(s)`;
  if (out.endsWith('.js')) {
    fs.writeFileSync(out, 'window.MP = window.MP || {};\nwindow.MP.DEFAULT_GRU = ' + JSON.stringify(json) + ';\n');
  } else {
    fs.writeFileSync(out, JSON.stringify(json));
  }
  console.log('Wrote', out);
})();
