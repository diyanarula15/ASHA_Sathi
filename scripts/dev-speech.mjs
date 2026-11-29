#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const venvPython = path.join(repoRoot, 'qa', 'stt-engine', 'venv', 'bin', 'python');
const python = existsSync(venvPython) ? venvPython : 'python3';

const env = { ...process.env };
const port = env.SPEECH_PORT || '8765';
env.SPEECH_PORT = port;

const localModelDir = path.join(repoRoot, 'qa', 'stt-engine', 'hindi-small-ct2');
if (!env.SPEECH_MODEL_DIR && existsSync(path.join(localModelDir, 'model.bin'))) {
  env.SPEECH_MODEL_DIR = localModelDir;
}

const child = spawn(
  python,
  ['-m', 'uvicorn', 'app:app', '--app-dir', 'server/speech', '--host', '127.0.0.1', '--port', port, '--no-access-log'],
  { cwd: repoRoot, env, stdio: 'inherit' },
);

const forwardSignal = (signal) => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill(signal);
  }
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('error', (error) => {
  process.stderr.write(`Failed to start speech server: ${error.message}\n`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (code !== null) {
    process.exit(code);
  }
  if (signal === 'SIGINT') {
    process.exit(130);
  }
  if (signal === 'SIGTERM') {
    process.exit(143);
  }
  process.exit(1);
});
