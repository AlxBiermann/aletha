// Android's `screenrecord` writes a WebM whose length counts from the boot of the device, so a
// player shows an hour of nothing. This puts the length of the recording in its place. Pure.

/** The elements of a WebM file this reads, by their EBML ids. */
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const DURATION = 0x4489;
const CLUSTER = 0x1f43b675;
const TIMECODE = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const INSIDE = new Set([SEGMENT, INFO, CLUSTER]);

interface Element {
  readonly id: number;
  readonly start: number;
  readonly end: number;
}

/** The big-endian number in the `length` bytes at `at`, its first byte without the bits of `mask`. */
function numberAt(bytes: Uint8Array, at: number, length: number, mask = 0xff): number {
  let value = (bytes[at] ?? 0) & mask;
  for (let i = 1; i < length; i += 1) value = value * 256 + (bytes[at + i] ?? 0);
  return value;
}

/** Every element from `from` to `to`, those inside a known container after it. */
function* elements(bytes: Uint8Array, from: number, to: number): Generator<Element> {
  let at = from;
  while (at < to) {
    const idLength = Math.clz32(bytes[at] ?? 0) - 23;
    const sizeAt = at + idLength;
    const sizeLength = Math.clz32(bytes[sizeAt] ?? 0) - 23;
    if (idLength > 4 || sizeLength > 8) return;
    const id = numberAt(bytes, at, idLength);
    const start = sizeAt + sizeLength;
    const end = start + numberAt(bytes, sizeAt, sizeLength, 0xff >> sizeLength);
    if (end > to) return;
    yield { id, start, end };
    if (INSIDE.has(id)) yield* elements(bytes, start, end);
    at = end;
  }
}

/**
 * Writes the time of the last frame of the WebM file `bytes` as its duration, in place, and gives
 * it in milliseconds; null, with nothing changed, for a file without frames or without a duration.
 */
export function setWebmDuration(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let duration: Element | null = null;
  let cluster = 0;
  let last: number | null = null;
  for (const element of elements(bytes, 0, bytes.length)) {
    const { id, start, end } = element;
    if (id === DURATION && end - start === 8) duration = element;
    if (id === TIMECODE) cluster = numberAt(bytes, start, end - start);
    // A block: the number of its track in one byte, then its time after the cluster's.
    if (id === SIMPLE_BLOCK) last = Math.max(last ?? 0, cluster + view.getInt16(start + 1));
  }
  if (duration === null || last === null) return null;
  view.setFloat64(duration.start, last);
  return last;
}
