type Change = { kind: "same" | "removed" | "added"; text: string };

export function compareWriting(before: string, after: string): Change[] {
  const tokenize = (text: string) => text.match(/\s+|[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*|[^\s]/gu) ?? [];
  const left = tokenize(before);
  const right = tokenize(after);
  let start = 0;
  while (start < left.length && left[start] === right[start]) start++;
  let end = 0;
  while (end < left.length - start && end < right.length - start &&
    left[left.length - end - 1] === right[right.length - end - 1]) end++;

  const removed = left.slice(start, left.length - end);
  const added = right.slice(start, right.length - end);
  const result: Change[] = [];
  function append(kind: Change["kind"], text: string) {
    if (!text) return;
    const last = result.at(-1);
    if (last?.kind === kind) last.text += text;
    else result.push({ kind, text });
  }
  append("same", left.slice(0, start).join(""));
  if (removed.length > 250 || added.length > 250) {
    append("removed", removed.join(""));
    append("added", added.join(""));
  } else {
    const columns = added.length + 1;
    const lengths = new Uint16Array((removed.length + 1) * columns);
    for (let row = removed.length - 1; row >= 0; row--) {
      for (let col = added.length - 1; col >= 0; col--) {
        const cell = row * columns + col;
        lengths[cell] = removed[row] === added[col] ? lengths[cell + columns + 1] + 1
          : Math.max(lengths[cell + columns], lengths[cell + 1]);
      }
    }
    let row = 0;
    let col = 0;
    while (row < removed.length || col < added.length) {
      const cell = row * columns + col;
      if (row < removed.length && removed[row] === added[col]) {
        append("same", removed[row++]);
        col++;
      } else if (row < removed.length && (col === added.length || lengths[cell + columns] >= lengths[cell + 1])) {
        append("removed", removed[row++]);
      } else {
        append("added", added[col++]);
      }
    }
  }
  append("same", left.slice(left.length - end).join(""));
  return result;
}
