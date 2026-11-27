// Code fences of `summary.md` as GitHub renders them (#151): where a fence opens and closes, and
// the layouts GitHub renders otherwise than they read. `lintSummary` (`summary.mjs`) scans each
// line with `scanLine`. Pure; no IO.

/**
 * A fence marker: a run of 3+ backticks (no backtick after it on the line: that is inline code)
 * or tildes, with its indentation.
 */
const FENCE = /^([ \t]*)(`{3,}(?=[^`]*$)|~{3,})/;
/** A line that may close a fence: the marker alone, with its indentation. */
const BARE_FENCE = /^( *)(`{3,}|~{3,})\s*$/;
/** A list item marker at any indentation, with the spaces up to the item's text. */
const ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;

/** The scan state before the first line: no fence open, no list item open. */
export const SCAN_START = { fence: null, itemCol: null };

/** Columns of the leading spaces and tabs of `line`, a tab advancing to the next multiple of 4. */
function indentWidth(line) {
  let width = 0;
  for (const char of /^[ \t]*/.exec(line)[0])
    width = char === "\t" ? width - (width % 4) + 4 : width + 1;
  return width;
}

/**
 * Whether a fence marker indented by `indent` opens a fence as GitHub renders it (#151): indented
 * with spaces only, 0–3 of them, or 0–3 beyond the text of the list item it sits in (`itemCol`,
 * null: none). Any other marker is indented code to GitHub: outside a list item the lint reads on
 * as text; under one it is a `fault`, since the lint would otherwise accept it silently.
 */
function openerVerdict(indent, itemCol) {
  const width = indent.length;
  const spaces = !indent.includes("\t");
  const reaches = (from) => from !== null && width >= from && width <= from + 3;
  if (spaces && (reaches(0) || reaches(itemCol))) return { opens: true, fault: null };
  if (itemCol === null) return { opens: false, fault: null };
  const how = spaces ? `${width} spaces` : "a tab";
  return {
    opens: false,
    fault: `has a code fence indented with ${how}, which GitHub renders as indented code; indent it with 0–3 spaces, or ${itemCol}–${itemCol + 3} under its bullet`,
  };
}

/**
 * What `line` does to the open `fence` (`{ marker, indent, n, nested }`): `close` when it is a
 * bare marker of the same kind, at least as long and at the opener's indentation; `short` when it
 * is not blank and indented less than the opener; else `code`.
 */
function fenceLine(fence, line) {
  const bare = BARE_FENCE.exec(line);
  const marker = bare?.[2] ?? "";
  const same = marker[0] === fence.marker[0] && marker.length >= fence.marker.length;
  if (same && bare[1].length === fence.indent) return "close";
  if (line.trim() !== "" && indentWidth(line) < fence.indent) return "short";
  return "code";
}

/** The text column of the list item a line outside code leaves open, given the one before. */
function nextItemCol(itemCol, line) {
  const item = ITEM.exec(line);
  if (item !== null) return item[0].length;
  return line.trim() === "" || /^\s/.test(line) ? itemCol : null;
}

/**
 * The fence marker of a line outside code, as `{ indent, marker, itemCol, onItem }`: right after a
 * list item's marker (`- ```sh`: indented to the item's text column, which becomes the open item,
 * `onItem`), or after the line's indentation (`itemCol`: the item open before); null without one.
 */
function fenceMarker(line, itemCol) {
  const item = ITEM.exec(line);
  const after = item === null ? null : FENCE.exec(line.slice(item[0].length));
  if (after !== null) {
    const col = item[0].length;
    return { indent: " ".repeat(col), marker: after[2], itemCol: col, onItem: true };
  }
  const match = FENCE.exec(line);
  return match === null ? null : { indent: match[1], marker: match[2], itemCol, onItem: false };
}

/**
 * A line outside code: the next state, whether it is code, and a marker's fault. A fence opened on
 * a list item's own line leaves that line a bullet (not code); the lines after it are code.
 */
function outsideLine(state, line, n) {
  const found = fenceMarker(line, state.itemCol);
  const verdict =
    found === null ? { opens: false, fault: null } : openerVerdict(found.indent, found.itemCol);
  if (verdict.opens) {
    const width = found.indent.length;
    const nested = found.itemCol !== null && width >= found.itemCol;
    const fence = { marker: found.marker, indent: width, n, nested };
    return { state: { fence, itemCol: found.itemCol }, code: !found.onItem, fault: null };
  }
  const next = { fence: null, itemCol: nextItemCol(state.itemCol, line) };
  return { state: next, code: false, fault: verdict.fault };
}

/**
 * One line `n` against the scan `state` (`{ fence, itemCol }`): `{ state, code, fault }`. The
 * first line indented less than its fence is a fault; in a list item GitHub also ends the fence
 * and the item before it, so the line is read as text.
 */
export function scanLine(state, line, n) {
  const { fence } = state;
  if (fence === null) return outsideLine(state, line, n);
  const kind = fenceLine(fence, line);
  if (kind === "code") return { state, code: true, fault: null };
  if (kind === "close") return { state: { ...state, fence: null }, code: true, fault: null };
  const fault = `is indented less than the code fence opened on line ${fence.n}; indent it at least as far as the fence`;
  if (!fence.nested) {
    const next = { ...state, fence: { ...fence, short: true } };
    return { state: next, code: true, fault: fence.short ? null : fault };
  }
  return {
    ...outsideLine({ ...state, fence: null }, line, n),
    fault: `${fault}: GitHub ends the fence and its list item here and renders the rest as text`,
  };
}
