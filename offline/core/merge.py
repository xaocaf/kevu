"""Three-way merge of one folder: here, the cloud, and the last synced copy. Same rules as online/src/lib/sync/merge.ts."""
from __future__ import annotations

import secrets
from dataclasses import dataclass, field

CONTENT = ("title", "username", "password", "website", "note", "category", "favorite", "order")


@dataclass
class Folder:
    name: str
    logins: list[dict]
    deleted: bool = False
    conflicts: int = field(default=0, compare=False)


def _content(login: dict) -> list:
    return [login[k] for k in CONTENT]


def _full(login: dict) -> list:
    return _content(login) + [login["deleted"]]


def _by_id(logins: list[dict]) -> dict[str, dict]:
    return {l["id"]: l for l in logins}


def same_logins(a: list[dict], b: list[dict]) -> bool:
    return len(a) == len(b) and all(x["id"] == y["id"] and _full(x) == _full(y) for x, y in zip(a, b))


def _reordered(logins: list[dict], base: list[dict]) -> bool:
    mine, theirs = _by_id(logins), _by_id(base)
    return [l["id"] for l in logins if l["id"] in theirs] != [l["id"] for l in base if l["id"] in mine]


def _edited(side: Folder, base: Folder) -> bool:
    """Added or changed items. Removed ones don't count: an edit must win over a folder delete."""
    known = _by_id(base.logins)
    return side.name != base.name or any(l["id"] not in known or _full(l) != _full(known[l["id"]]) for l in side.logins)


def _conflict_copy(login: dict) -> dict:
    return dict(login, id=secrets.token_hex(8), title=login["title"] + " (conflict copy)", order=dict(login["order"]))


def merge_logins(local: list[dict], remote: list[dict], base: list[dict] | None) -> tuple[list[dict], int]:
    L, R, B = _by_id(local), _by_id(remote), _by_id(base or [])
    first, second = (local, remote) if base is None or _reordered(local, base) else (remote, local)
    out, conflicts = [], 0
    for i in dict.fromkeys(l["id"] for l in [*first, *second]):
        l, r, b = L.get(i), R.get(i), B.get(i)
        if b is None:
            out.append(l or r)
            if l and r and _full(l) != _full(r):
                out.append(_conflict_copy(r))
                conflicts += 1
            continue
        l_changed = l is None or _full(l) != _full(b)
        r_changed = r is None or _full(r) != _full(b)
        if not (l_changed and r_changed):
            keep = r if r_changed else l
            if keep:
                out.append(keep)
        elif l and r:
            l_edit, r_edit = _content(l) != _content(b), _content(r) != _content(b)
            if _full(l) == _full(r):
                out.append(l)
            elif l["deleted"] and r_edit and not r["deleted"]:
                out.append(r)
            elif r["deleted"] and l_edit and not l["deleted"]:
                out.append(l)
            else:
                out += [l, _conflict_copy(r)]
                conflicts += 1
        elif l:
            out.append(l)
        elif r:
            out.append(dict(r, deleted=0))
    return out, conflicts


def merge_folder(local: Folder, remote: Folder, base: Folder | None) -> Folder:
    name, deleted, clash = local.name, local.deleted and remote.deleted, 0
    if base is None:
        clash = int(local.name != remote.name)
    else:
        if remote.name != base.name:
            if local.name == base.name:
                name = remote.name
            elif local.name != remote.name:
                clash = 1
        if local.deleted != remote.deleted:
            deleted = not _edited(remote if local.deleted else local, base)
    logins, conflicts = merge_logins(local.logins, remote.logins, base.logins if base else None)
    return Folder(name, logins, deleted, conflicts + clash)
