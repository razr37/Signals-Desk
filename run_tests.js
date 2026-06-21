#!/usr/bin/env node
// Runs both automated test suites for Signal Desk. Exit code is non-zero if
// either suite fails, so this can be wired into a pre-commit hook or CI step
// if this project ever moves into a maintained repo.

const { execSync } = require('child_process');

function run(label, file) {
  console.log(`\n========== ${label} ==========`);
  try {
    execSync(`node ${file}`, { stdio: 'inherit', cwd: __dirname });
    return true;
  } catch (e) {
    return false;
  }
}

const engineOk = run('Engine unit tests', 'test_engine.js');
const dataLayerOk = run('Data layer unit tests', 'test_data_layer.js');
const backtestOk = run('Backtest engine unit tests', 'test_backtest_engine.js');
const appOk = run('App integration tests', 'test_app_integration.js');

console.log('\n=================================');
console.log(`Engine tests:          ${engineOk ? 'PASS' : 'FAIL'}`);
console.log(`Data layer tests:      ${dataLayerOk ? 'PASS' : 'FAIL'}`);
console.log(`Backtest engine tests: ${backtestOk ? 'PASS' : 'FAIL'}`);
console.log(`Integration tests:     ${appOk ? 'PASS' : 'FAIL'}`);
console.log('=================================\n');

process.exit(engineOk && dataLayerOk && backtestOk && appOk ? 0 : 1);
