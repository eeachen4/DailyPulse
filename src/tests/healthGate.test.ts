import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateHealthGate } from '../healthGate';
import type { Source, SourceHealth } from '../types';

function entry(partial: Partial<SourceHealth> & Pick<SourceHealth, 'source'>): SourceHealth {
  return {
    status: 'healthy',
    currentCount: 20,
    publishedCount: 20,
    minCount: 1,
    critical: false,
    consecutiveFailures: 0,
    maxConsecutiveFailures: 3,
    fallbackUsed: false,
    ...partial,
  };
}

const ALL: Source[] = [
  'appstore', 'googleplay', 'producthunt', 'reddit', 'bluesky', 'mastodon',
  'gdelt', 'hackernews', 'github', 'huggingface', 'stackoverflow', 'arxiv', 'rss',
];

function healthyHealth(): SourceHealth[] {
  return ALL.map((source) => entry({ source }));
}

test('health gate warns instead of failing when a single critical source is down', () => {
  const health = healthyHealth().map((item) => item.source === 'arxiv'
    ? entry({
      source: 'arxiv',
      status: 'stale',
      currentCount: 0,
      publishedCount: 70,
      critical: true,
      consecutiveFailures: 15,
      maxConsecutiveFailures: 2,
      fallbackUsed: true,
    })
    : item);
  const result = evaluateHealthGate(health, { requiredSources: ALL });
  assert.deepEqual(result.failures, []);
  assert.ok(result.warnings.some((warning) => warning.includes('arxiv')));
});

test('health gate fails when multiple critical sources exceed their failure limit', () => {
  const health = healthyHealth().map((item) => {
    if (item.source === 'arxiv' || item.source === 'rss') {
      return entry({
        source: item.source,
        status: 'stale',
        currentCount: 0,
        publishedCount: 10,
        critical: true,
        consecutiveFailures: 9,
        maxConsecutiveFailures: 2,
        fallbackUsed: true,
      });
    }
    return item;
  });
  const result = evaluateHealthGate(health, { requiredSources: ALL });
  assert.ok(result.failures.some((failure) => failure.includes('关键来源')));
});

test('health gate fails when overall source coverage collapses', () => {
  const health = healthyHealth().map((item, index) => index < 8
    ? entry({ source: item.source, status: 'failed', currentCount: 0, publishedCount: 5 })
    : item);
  const result = evaluateHealthGate(health, { requiredSources: ALL });
  assert.ok(result.failures.some((failure) => failure.includes('覆盖率')));
});

test('health gate fails when a critical source has no usable data at all', () => {
  const health = healthyHealth().map((item) => item.source === 'github'
    ? entry({
      source: 'github',
      status: 'failed',
      currentCount: 0,
      publishedCount: 0,
      critical: true,
      consecutiveFailures: 1,
      maxConsecutiveFailures: 2,
    })
    : item);
  const result = evaluateHealthGate(health, { requiredSources: ALL });
  assert.ok(result.failures.some((failure) => failure.includes('github')));
});

test('health gate only warns for long-running non-critical source failures', () => {
  const health = healthyHealth().map((item) => item.source === 'gdelt'
    ? entry({
      source: 'gdelt',
      status: 'stale',
      currentCount: 11,
      publishedCount: 9,
      consecutiveFailures: 30,
      maxConsecutiveFailures: 3,
      fallbackUsed: true,
    })
    : item);
  const result = evaluateHealthGate(health, { requiredSources: ALL });
  assert.deepEqual(result.failures, []);
  assert.ok(result.warnings.some((warning) => warning.includes('gdelt')));
});
