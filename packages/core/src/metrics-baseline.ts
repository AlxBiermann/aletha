import type { ViolationCounts } from "./baseline.ts";

/** A baseline change in first-parent order. A removal or unreadable version clears the value. */
export interface BaselinePoint {
  readonly committedAt: string;
  readonly violations: number | null;
}

/** Total violations, not the number of files, rules or measured values. */
export function baselineViolations(counts: ViolationCounts): number {
  let total = 0;
  for (const rules of counts.values()) {
    for (const count of rules.values()) total += count;
  }
  return total;
}

/** Last point through the end of the UTC day, given oldest first, including ties. */
export function pointAtDay<T extends { readonly committedAt: string }>(
  points: readonly T[],
  day: string,
): T | null {
  const end = `${day}T23:59:59Z`;
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i];
    if (point && point.committedAt <= end) return point;
  }
  return null;
}

export function baselineAtDay(points: readonly BaselinePoint[], day: string): number | null {
  return pointAtDay(points, day)?.violations ?? null;
}

export function baselineLine(day: string, violations: number | null): string {
  return violations === null
    ? `  not measured: baseline violations (no readable .aletha/baseline.json at the last change on or before ${day})`
    : `  baseline violations ${String(violations)}`;
}
