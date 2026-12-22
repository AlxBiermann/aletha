/** Finds the state machine of a feature map among its fenced code blocks. */
import type { FencedBlock } from "./feature-map-fence.ts";
import { STATE_MAP_FENCE, readStateMap } from "./state-map.ts";
import type { StateMapRead } from "./state-map.ts";

/** The state machine of a feature map; `present` is false without a block. */
export interface FeatureMapStates extends StateMapRead {
  readonly present: boolean;
}

/**
 * The `aletha-states` block of `fences`: at most one, closed, in the section `home`. The first one
 * is read also when it stands elsewhere or a second one follows. Findings are sorted by line.
 */
export function statesOf(fences: readonly FencedBlock[], home: string): FeatureMapStates {
  const [block, ...others] = fences.filter(({ info }) => info === STATE_MAP_FENCE);
  if (block === undefined) return { present: false, model: null, findings: [] };
  const { model, findings } = block.closed
    ? readStateMap(block.text, block.line + 1)
    : { model: null, findings: [] };
  const placed = [
    ...(block.closed ? [] : [{ line: block.line, message: "the block is not closed by a fence" }]),
    ...(block.section === home
      ? []
      : [{ line: block.line, message: `the block belongs under "## ${home}"` }]),
    ...others.map(({ line }) => ({
      line,
      message: `a second block; a feature map has at most one (line ${String(block.line)})`,
    })),
  ].map(({ line, message }) => ({ line, message: `${STATE_MAP_FENCE}: ${message}` }));
  return {
    present: true,
    model,
    findings: [...placed, ...findings].sort((a, b) => a.line - b.line),
  };
}
