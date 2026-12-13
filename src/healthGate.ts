import { coverageGateFailures, healthGateFailures } from './sourceHealth';
import type { Source, SourceHealth } from './types';

export interface HealthGateOptions {
  /** 需要评估本轮覆盖的来源；为空时不做覆盖率检查。 */
  requiredSources?: readonly Source[];
  /**
   * 本轮实际有数据的来源占比下限（0–1，默认 0.5）。
   * 低于下限说明采集整体出了问题，而不是单个来源挂掉。
   */
  minCoverageRatio?: number;
  /**
   * 允许同时长期超限的关键来源数量（默认 1）。
   * 单个关键来源挂掉只告警，多个同时挂才判定为系统性问题。
   */
  maxCriticalFailures?: number;
}

export interface HealthGateResult {
  /** 系统性问题：应让 workflow 失败并阻止部署。 */
  failures: string[];
  /** 局部降级：只告警，不标红、不拦部署。 */
  warnings: string[];
}

function describe(entry: SourceHealth): string {
  return `${entry.source}(${entry.consecutiveFailures}/${entry.maxConsecutiveFailures})`;
}

/**
 * 健康门禁分级评估。
 *
 * 旧策略是「任一关键来源连续超限」或「任一来源本轮 0 条」就整体失败，
 * 结果单个外部数据源长期不可用（例如 arXiv）会让 Daily Fetch 和
 * Deploy 每天全红、站点停在旧快照，反而掩盖真正的新问题。
 *
 * 新策略：局部降级只产生 warning；只有覆盖率过低、多个关键来源
 * 同时长期超限、或关键来源连历史保底数据都没有时才 failure。
 */
export function evaluateHealthGate(
  health: SourceHealth[],
  options: HealthGateOptions = {},
): HealthGateResult {
  const failures: string[] = [];
  const warnings: string[] = [];
  const minCoverageRatio = options.minCoverageRatio ?? 0.5;
  const maxCriticalFailures = options.maxCriticalFailures ?? 1;
  const requiredSources = options.requiredSources ?? [];

  if (requiredSources.length) {
    const missing = coverageGateFailures(health, requiredSources);
    const covered = requiredSources.length - missing.length;
    const ratio = covered / requiredSources.length;
    if (missing.length) {
      warnings.push(
        `本轮来源覆盖不足：${missing.map((entry) => entry.source).join(', ')}（${covered}/${requiredSources.length}）`,
      );
    }
    if (ratio < minCoverageRatio) {
      failures.push(
        `来源覆盖率过低：${covered}/${requiredSources.length}（${Math.round(ratio * 100)}%），低于门槛 ${Math.round(minCoverageRatio * 100)}%`,
      );
    }
  }

  const criticalFailures = healthGateFailures(health);
  if (criticalFailures.length) {
    warnings.push(
      `关键来源超过连续失败上限：${criticalFailures.map(describe).join(', ')}`,
    );
  }
  if (criticalFailures.length > maxCriticalFailures) {
    failures.push(
      `${criticalFailures.length} 个关键来源同时超过连续失败上限（允许 ${maxCriticalFailures} 个）：${criticalFailures.map((entry) => entry.source).join(', ')}`,
    );
  }

  const emptyCritical = health.filter(
    (entry) => entry.critical && entry.currentCount < 1 && entry.publishedCount < 1,
  );
  if (emptyCritical.length) {
    failures.push(
      `关键来源无可用数据（本轮与历史保底均为空）：${emptyCritical.map((entry) => entry.source).join(', ')}`,
    );
  }

  const longNonCritical = health.filter(
    (entry) => !entry.critical
      && entry.status !== 'healthy'
      && entry.consecutiveFailures > entry.maxConsecutiveFailures,
  );
  if (longNonCritical.length) {
    warnings.push(
      `非关键来源超过连续失败上限：${longNonCritical.map(describe).join(', ')}`,
    );
  }

  return { failures, warnings };
}
