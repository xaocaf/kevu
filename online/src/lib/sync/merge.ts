/** Three-way merge by login id: local, remote and the last synced copy.
 *  Nothing is deleted because of a failed, empty or undecryptable download. */

import type { Login } from '../../core/types';

export interface FolderSnapshot {
  name: string;
  logins: Login[];
  deleted: boolean;
}

export interface MergeResult extends FolderSnapshot {
  conflicts: string[];
  folderConflict: string | null;
}

const content = (l: Login) => JSON.stringify([
  l.title, l.username, l.password, l.website, l.note, l.category, l.favorite, l.order,
]);
const full = (l: Login) => JSON.stringify([content(l), l.deleted]);

export const sameLogins = (a: Login[], b: Login[]): boolean =>
  a.length === b.length && a.every((l, i) => l.id === b[i]!.id && full(l) === full(b[i]!));

/** True when the logins both lists share are in a different order. */
function reordered(list: Login[], base: Login[]): boolean {
  const inList = new Set(list.map((l) => l.id)), inBase = new Set(base.map((l) => l.id));
  const a = list.filter((l) => inBase.has(l.id)), b = base.filter((l) => inList.has(l.id));
  return a.some((l, i) => l.id !== b[i]!.id);
}

/** Added or changed logins. Removed ones do not count: an edit must win over a folder delete. */
function edited(side: FolderSnapshot, base: FolderSnapshot): boolean {
  const known = byId(base.logins);
  return side.name !== base.name || side.logins.some((l) => {
    const b = known.get(l.id);
    return !b || full(l) !== full(b);
  });
}

function conflictCopy(l: Login): Login {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return { ...l, id, title: `${l.title} (conflict copy)`, order: { ...l.order } };
}

function byId(logins: Login[]): Map<string, Login> {
  return new Map(logins.map((l) => [l.id, l]));
}

export function mergeLogins(local: Login[], remote: Login[], base: Login[] | null): { logins: Login[]; conflicts: string[] } {
  const conflicts: string[] = [];
  const out: Login[] = [];
  if (!base) {
    // No last synced copy: keep everything from both sides and delete nothing.
    const L = byId(local), R = byId(remote);
    for (const id of new Set([...local, ...remote].map((l) => l.id))) {
      const l = L.get(id), r = R.get(id);
      if (l && r) {
        out.push({ ...l, order: { ...l.order } });
        if (full(l) !== full(r)) { out.push(conflictCopy(r)); conflicts.push(id); }
      } else out.push({ ...(l ?? r)!, order: { ...(l ?? r)!.order } });
    }
    return { logins: out, conflicts };
  }

  const B = byId(base);
  const L = byId(local);
  const R = byId(remote);
  const ids = new Set(reordered(local, base)
    ? [...L.keys(), ...R.keys(), ...B.keys()]
    : [...R.keys(), ...L.keys(), ...B.keys()]);

  for (const id of ids) {
    const b = B.get(id), l = L.get(id), r = R.get(id);
    if (!b) {
      if (l && r) {
        out.push(l);
        if (full(l) !== full(r)) { out.push(conflictCopy(r)); conflicts.push(id); }
      } else if (l || r) out.push((l ?? r)!);
      continue;
    }
    const lChanged = !l || full(l) !== full(b);
    const rChanged = !r || full(r) !== full(b);
    if (!lChanged && !rChanged) {
      if (l) out.push(l);
      continue;
    }
    if (!lChanged && rChanged) {
      if (r) out.push(r);
      continue; // remote purge
    }
    if (lChanged && !rChanged) {
      if (l) out.push(l);
      continue; // local purge
    }
    // Both sides changed.
    if (l && r && full(l) === full(r)) {
      out.push(l);
      continue;
    }
    const lEdit = !!l && content(l) !== content(b);
    const rEdit = !!r && content(r) !== content(b);
    const lDeleted = !!l && l.deleted > 0;
    const rDeleted = !!r && r.deleted > 0;
    if (lDeleted && rEdit && !rDeleted && r) out.push({ ...r, deleted: 0 });
    else if (rDeleted && lEdit && !lDeleted && l) out.push({ ...l, deleted: 0 });
    else if (l && r) {
      out.push(l);
      out.push(conflictCopy(r));
      conflicts.push(id);
    } else if (l) out.push(l);
    else if (r) out.push({ ...r, deleted: 0 });
  }
  return { logins: out, conflicts };
}

export function mergeFolder(local: FolderSnapshot, remote: FolderSnapshot, base: FolderSnapshot | null): MergeResult {
  let name = local.name;
  let deleted = local.deleted && remote.deleted;
  let folderConflict: string | null = null;

  if (base) {
    const lRenamed = local.name !== base.name;
    const rRenamed = remote.name !== base.name;
    if (rRenamed && !lRenamed) name = remote.name;
    else if (lRenamed && rRenamed && local.name !== remote.name) {
      folderConflict = `${remote.name} (conflict copy)`;
    }
    const lDeleted = local.deleted;
    const rDeleted = remote.deleted;
    if (lDeleted && !rDeleted) {
      deleted = !edited(remote, base);
    } else if (rDeleted && !lDeleted) {
      deleted = !edited(local, base);
    } else deleted = lDeleted || rDeleted;
  } else if (local.name !== remote.name) {
    folderConflict = `${remote.name} (conflict copy)`;
  }

  const merged = mergeLogins(local.logins, remote.logins, base?.logins ?? null);
  return { name, deleted, logins: merged.logins, conflicts: merged.conflicts, folderConflict };
}
