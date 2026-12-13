import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateHealthGate } from '../healthGate';
import { SOURCES, SOURCE_META, type FeedData, type Source, type SourceHealth } from '../types';

function statusLabel(entry: SourceHealth): string {
  switch (entry.status) {
    case 'healthy':
      return '✅ healthy';
    case 'stale':
      return '♻️ stale';
    case 'degraded':
      return '⚠️ degraded';
    default:
      return '❌ failed';
  }
}

function markdownTable(health: SourceHealth[]): string {
  const rows = health.map((entry) => [
    SOURCE_META[entry.source].label,
    statusLabel(entry),
    `${entry.currentCount} / ${entry.minCount}`,
    String(entry.publishedCount),
    entry.fallbackUsed ? `是（${entry.staleFrom ?? 'unknown'}）` : '否',
    `${entry.consecutiveFailures} / ${entry.maxConsecutiveFailures}`,
    String(entry.categories?.filter((category) => category.status !== 'healthy').length ?? 0),
    entry.critical ? '是' : '否',
  ]);
  return [
    '## DailyPulse 来源健康',
    '',
    '| 来源 | 状态 | 当前 / 门槛 | 发布条数 | 历史保底 | 连续失败 / 上限 | 异常类别 | 关键来源 |',
    '| --- | --- | ---: | ---: | --- | ---: | ---: | --- |',
    ...rows.map((row) => `| ${row.join(' | ')} |`),
    '',
  ].join('\n');
}

function ratioEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : fallback;
}

function countEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

async function main(): Promise<void> {
  const filePath = path.resolve(process.cwd(), 'data/daily.json');
  const data = JSON.parse(await readFile(filePath, 'utf-8')) as FeedData;
  const health = data.sourceHealth ?? [];
  if (!health.length) {
    if (process.env.REQUIRE_SOURCE_HEALTH === 'true') throw new Error('生产快照缺少 sourceHealth');
    console.warn('[check:health] 当前数据没有 sourceHealth，跳过健康门禁。');
    return;
  }

  const report = markdownTable(health);
  console.log(report);

  const configuredRequired = process.env.REQUIRED_SOURCES?.split(',')
    .map((source) => source.trim())
    .filter((source): source is Source => SOURCES.includes(source as Source));
  const requiredSources = process.env.REQUIRE_ALL_SOURCES === 'true'
    ? SOURCES
    : configuredRequired ?? [];

  // 局部降级只告警；只有系统性问题（覆盖率过低、多个关键来源同时
  // 长期超限、关键来源无可用数据）才让 workflow 失败并阻止部署。
  const { failures, warnings } = evaluateHealthGate(health, {
    requiredSources,
    minCoverageRatio: ratioEnv(process.env.HEALTH_GATE_MIN_COVERAGE_RATIO, 0.5),
    maxCriticalFailures: countEnv(process.env.HEALTH_GATE_MAX_CRITICAL_FAILURES, 1),
  });

  for (const warning of warnings) {
    console.warn(`[check:health] 警告：${warning}`);
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::warning title=DailyPulse 来源健康::${warning}`);
    }
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const notes = [
      ...warnings.map((warning) => `- ⚠️ ${warning}`),
      ...failures.map((failure) => `- ❌ ${failure}`),
    ];
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      report + (notes.length ? `${notes.join('\n')}\n\n` : ''),
      'utf-8',
    );
  }

  if (failures.length) throw new Error(failures.join('；'));
  console.log(warnings.length ? '[check:health] 通过（有警告）' : '[check:health] 通过');
}

main().catch((error) => {
  console.error(`[check:health] 失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
