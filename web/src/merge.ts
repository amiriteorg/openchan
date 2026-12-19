/**
 * Three-way merge against what the server held at the last sync, so a removal
 * on one device sticks instead of being brought back by another device's copy:
 * - on the server but not in the base: added elsewhere, keep
 * - in the base but gone from the server: removed elsewhere, drop
 * - in the base but gone from here: removed here, drop
 * - here but neither in the base nor on the server: added here, keep
 * Where both have it, `pick` chooses.
 */
export function merge3<T>(local: T[], server: T[], base: Set<string>, id: (t: T) => string, pick: (l: T, s: T) => T = (l) => l): T[] {
  const here = new Map(local.map((t) => [id(t), t]));
  const there = new Map(server.map((t) => [id(t), t]));
  const out: T[] = [];
  const seen = new Set<string>();
  for (const t of [...local, ...server]) {
    const k = id(t);
    if (seen.has(k)) continue;
    seen.add(k);
    const l = here.get(k);
    const r = there.get(k);
    if (l && r) out.push(pick(l, r));
    else if (l && !base.has(k)) out.push(l); // added here
    else if (r && !base.has(k)) out.push(r); // added elsewhere
    // otherwise it was in the base and one side removed it
  }
  return out;
}
