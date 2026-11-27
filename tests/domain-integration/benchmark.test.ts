import { mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { parseVisit } from '../../src/domain/parser/parseVisit';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { createWorkingDraft } from '../../src/domain/draft';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';

it('measures the actual parser on synthetic transcripts up to 1,000 characters (desktop only)', () => {
  const draft = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, {
    clock: fixedClock, createId: () => 'benchmark-draft',
  });
  const context = { draft, source: 'typed' as const };
  const inputs = [
    { name: 'submitted sample', text: PRIMARY_TRANSCRIPT },
    { name: 'Hindi digits and words', text: 'सात महीने, बीपी १३०/९०, सूजन, IFA de diya, एक हफ्ते बाद follow-up।' },
    { name: '1000-character residual notes', text: `${PRIMARY_TRANSCRIPT} ${'अज्ञात विवरण 42 '.repeat(100)}`.slice(0, 1000) },
  ];
  const warmups = 30;
  const runs = 100;
  const samples = inputs.map(({ name, text }) => {
    for (let i = 0; i < warmups; i += 1) parseVisit(text, context);
    const times: number[] = [];
    for (let i = 0; i < runs; i += 1) {
      const start = performance.now();
      parseVisit(text, context);
      times.push(performance.now() - start);
    }
    expect(parseVisit(text, context).fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(text.length).toBeLessThanOrEqual(1000);
    times.sort((a, b) => a - b);
    const round = (value: number) => Number(value.toFixed(4));
    return {
      name, characters: text.length, runs, warmups,
      meanMs: round(times.reduce((sum, time) => sum + time, 0) / runs),
      p50Ms: round(times[Math.ceil(runs * 0.5) - 1]!),
      p95Ms: round(times[Math.ceil(runs * 0.95) - 1]!),
      maxMs: round(times.at(-1)!),
    };
  });
  const report = {
    environment: { node: process.version, platform: platform(), arch: arch(), os: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length },
    testDate: '2026-11-27', timezone: 'Asia/Kolkata',
    scope: 'Desktop parser microbenchmark, no target Android performance claim.', samples,
  };
  mkdirSync('qa', { recursive: true });
  writeFileSync('qa/phase-02-benchmark.json', `${JSON.stringify(report, null, 2)}\n`);
  console.info('Phase 2 parser benchmark:', JSON.stringify(report));
}, 15_000);
