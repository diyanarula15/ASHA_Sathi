#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
if (env.SPEECH_PORT && !env.SPEECH_PROXY_TARGET) {
  env.SPEECH_PROXY_TARGET = `http://127.0.0.1:${env.SPEECH_PORT}`;
}

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const speech = spawn(process.execPath, [path.join(repoRoot, 'scripts', 'dev-speech.mjs')], {
  cwd: repoRoot,
  env,
  stdio: 'inherit',
});
const web = spawn(npmCmd, ['run', 'dev'], {
  cwd: repoRoot,
  env,
  stdio: 'inherit',
});

const children = [speech, web];
let shuttingDown = false;
let finalCode = 0;
let killTimer = null;

const isAlive = (child) => child.exitCode === null && child.signalCode === null;

const shutdown = (signal, code) => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  finalCode = code;
  for (const child of children) {
    if (isAlive(child)) {
      child.kill(signal);
    }
  }
  killTimer = setTimeout(() => {
    for (const child of children) {
      if (isAlive(child)) {
        child.kill('SIGKILL');
      }
    }
    process.exit(finalCode);
  }, 3000);
  killTimer.unref();
};

for (const child of children) {
  child.on('error', (error) => {
    process.stderr.write(`Process error: ${error.message}\n`);
    shutdown('SIGTERM', 1);
  });

  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      const nextCode = code !== null ? code : signal ? 1 : 0;
      shutdown('SIGTERM', nextCode);
    }
    if (children.every((item) => !isAlive(item))) {
      if (killTimer) {
        clearTimeout(killTimer);
      }
      process.exit(finalCode);
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
