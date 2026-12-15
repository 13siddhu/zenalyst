#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { Command } from 'commander';
import { parse } from 'csv-parse/sync';

const program = new Command();
program
  .requiredOption('--generated <dir>', 'Generated output directory')
  .requiredOption('--expected <dir>', 'Expected answer_key_july directory')
  .parse(process.argv);

const opts = program.opts();

async function readCsvSet(filePath, keyFn) {
  const raw = await fs.readFile(filePath, 'utf8');
  const rows = parse(raw, { columns: true, skip_empty_lines: true, trim: true });
  return new Set(rows.map(keyFn));
}

function scoreSets(genSet, expSet, label) {
  const tp = [...genSet].filter((k) => expSet.has(k)).length;
  const fp = [...genSet].filter((k) => !expSet.has(k));
  const fn = [...expSet].filter((k) => !genSet.has(k));

  const precision = genSet.size > 0 ? tp / genSet.size : 0;
  const recall = expSet.size > 0 ? tp / expSet.size : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  console.log(`\n=== ${label} ===`);
  console.log(`TP: ${tp}, FP: ${fp.length}, FN: ${fn.length}`);
  console.log(`Precision: ${(precision * 100).toFixed(2)}% | Recall: ${(recall * 100).toFixed(2)}% | F1: ${(f1 * 100).toFixed(2)}%`);
  if (fp.length > 0) console.log('False Positives:', fp.slice(0, 10));
  if (fn.length > 0) console.log('False Negatives:', fn.slice(0, 10));
}

const genMatches = await readCsvSet(
  path.join(opts.generated, 'matches.csv'),
  (r) => `${r.left_source}:${r.left_id}->${r.right_source}:${r.right_id}`
);
const expMatches = await readCsvSet(
  path.join(opts.expected, 'matches.csv'),
  (r) => `${r.left_source}:${r.left_id}->${r.right_source}:${r.right_id}`
);
scoreSets(genMatches, expMatches, 'matches.csv');

const genEx = await readCsvSet(
  path.join(opts.generated, 'exceptions.csv'),
  (r) => `${r.source}:${r.record_id}:${r.exception_type}`
);
const expEx = await readCsvSet(
  path.join(opts.expected, 'exceptions.csv'),
  (r) => `${r.source}:${r.record_id}:${r.exception_type}`
);
scoreSets(genEx, expEx, 'exceptions.csv');

const genMis = JSON.parse(await fs.readFile(path.join(opts.generated, 'mis_summary.json'), 'utf8'));
const expMis = JSON.parse(await fs.readFile(path.join(opts.expected, 'mis_summary.json'), 'utf8'));

console.log('\n=== mis_summary.json ===');
for (const month of Object.keys(expMis)) {
  const g = genMis[month] || {};
  const e = expMis[month];
  for (const field of Object.keys(e)) {
    if (typeof e[field] === 'number') {
      const diff = Math.abs((g[field] ?? 0) - e[field]);
      const ok = diff <= 1.0 ? 'OK' : `MISMATCH (diff=${diff.toFixed(2)})`;
      console.log(`${month}.${field}: gen=${g[field]} exp=${e[field]} -> ${ok}`);
    } else {
      const ok = JSON.stringify(g[field]) === JSON.stringify(e[field]) ? 'OK' : 'DIFF';
      console.log(`${month}.${field}: ${ok}`);
    }
  }
}

