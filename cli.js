#!/usr/bin/env node
import 'dotenv/config';
import { Command } from 'commander';
import { initSchema, closePool } from './src/db/pool.js';
import { ingestAll } from './src/ingest/loader.js';
import { runReconciliation } from './src/reconcile/engine.js';
import { calculateAllMIS } from './src/mis/calculator.js';
import { exportOutputs } from './src/export/writer.js';

const program = new Command();

program
  .name('zenalyst-mis')
  .description('3-way financial reconciliation CLI (SAP, Tally, Bank)')
  .requiredOption('--input <folder>', 'Input folder containing SAP, Tally, and Bank CSVs')
  .requiredOption('--output <folder>', 'Output folder for reconciled MIS reports')
  .option('--month <YYYY-MM>', 'Optional fiscal month filter (e.g. 2026-07)')
  .option('--rules <file>', 'Optional custom reconciliation rules JSON file')
  .action(async (options) => {
    try {
      const months = options.month ? [options.month] : null;
      await initSchema();
      await ingestAll(options.input);
      await runReconciliation({ rulesPath: options.rules });
      const misData = await calculateAllMIS(months);
      await exportOutputs(options.output, months, misData);
      console.log('Pipeline completed.');
    } catch (err) {
      console.error('Pipeline failed:', err.message);
      process.exitCode = 1;
    } finally {
      await closePool();
    }
  });

program.parseAsync(process.argv);

