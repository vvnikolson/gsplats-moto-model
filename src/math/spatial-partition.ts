/** Partitions owned indices over finite packed XYZ, keeping the sort order within each leaf. */
export function partitionSplatIndices(
  positions: ArrayLike<number>,
  indices: number[],
  levels: number,
): number[][];
/**
 * Partitions owned indices over finite packed XYZ.
 * Blocks are disjoint views with unspecified internal order; splits break ties by source index.
 */
export function partitionSplatIndices(
  positions: ArrayLike<number>,
  indices: Uint32Array,
  levels: number,
): Uint32Array[];
export function partitionSplatIndices(
  positions: ArrayLike<number>,
  indices: number[] | Uint32Array,
  levels: number,
): (number[] | Uint32Array)[] {
  const blocks: (number[] | Uint32Array)[] = [];

  function split(range: number[] | Uint32Array, remaining: number): void {
    if (remaining === 0 || range.length < 2) {
      blocks.push(range);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < range.length; i++) {
      const offset = range[i]! * 3;
      const x = positions[offset]!;
      const y = positions[offset + 1]!;
      const z = positions[offset + 2]!;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    }
    let axis = 0;
    let span = maxX - minX;
    if (maxY - minY > span) {
      axis = 1;
      span = maxY - minY;
    }
    if (maxZ - minZ > span) {
      axis = 2;
      span = maxZ - minZ;
    }
    if (span === 0) {
      blocks.push(range);
      return;
    }
    const compare = (a: number, b: number) =>
      positions[a * 3 + axis]! - positions[b * 3 + axis]! || a - b;
    const middle = Math.floor(range.length / 2);
    if (range instanceof Uint32Array) {
      selectMedian(range, middle, compare);
      split(range.subarray(0, middle), remaining - 1);
      split(range.subarray(middle), remaining - 1);
    } else {
      // Sampling adds coordinates in leaf order, so keep the full sort for plain arrays.
      range.sort(compare);
      split(range.slice(0, middle), remaining - 1);
      split(range.slice(middle), remaining - 1);
    }
  }

  split(indices, levels);
  return blocks;
}

/** Puts the split at `middle` in place without sorting either side. */
function selectMedian(
  range: Uint32Array,
  middle: number,
  compare: (a: number, b: number) => number,
): void {
  let first = 0;
  let last = range.length - 1;
  let workLeft = 8 * range.length;
  while (first < last) {
    workLeft -= last - first + 1;
    if (workLeft < 0) {
      // Bound work on uneven splits. Everything outside this window is already partitioned.
      range.subarray(first, last + 1).sort(compare);
      return;
    }
    let a = range[first]!;
    let pivot = range[Math.floor((first + last) / 2)]!;
    const c = range[last]!;
    if (compare(pivot, a) < 0) {
      [a, pivot] = [pivot, a];
    }
    if (compare(c, pivot) < 0) {
      pivot = compare(c, a) < 0 ? a : c;
    }
    let left = first;
    let right = last;
    while (left <= right) {
      while (compare(range[left]!, pivot) < 0) {
        left++;
      }
      while (compare(pivot, range[right]!) < 0) {
        right--;
      }
      if (left <= right) {
        const index = range[left]!;
        range[left++] = range[right]!;
        range[right--] = index;
      }
    }
    if (middle <= right) {
      last = right;
    } else if (middle >= left) {
      first = left;
    } else {
      return; // The scans met at the median.
    }
  }
}
