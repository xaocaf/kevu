import { describe, expect, it } from 'vitest';
import type { Login } from '../src/core/types';
import { mergeFolder, mergeLogins, type FolderSnapshot } from '../src/lib/sync/merge';

const login = (id: string, title: string, extra: Partial<Login> = {}): Login => ({
  id, title, username: '', password: '', website: '', note: '', category: '',
  favorite: false, order: {}, deleted: 0, updated: 1, ...extra,
});

const folder = (name: string, logins: Login[], deleted = false): FolderSnapshot => ({ name, logins, deleted });

describe('three-way merge', () => {
  it('takes a one-sided change', () => {
    const base = [login('1', 'Base')];
    expect(mergeLogins([login('1', 'Local')], base, base).logins).toEqual([login('1', 'Local')]);
    expect(mergeLogins(base, [login('1', 'Remote')], base).logins).toEqual([login('1', 'Remote')]);
  });

  it('keeps both sides with a labelled conflict copy when both changed', () => {
    const base = [login('1', 'Base')];
    const result = mergeLogins([login('1', 'Local')], [login('1', 'Remote')], base);
    expect(result.logins).toHaveLength(2);
    expect(result.logins.some((l) => l.title === 'Local')).toBe(true);
    expect(result.logins.some((l) => l.title === 'Remote (conflict copy)')).toBe(true);
    expect(result.conflicts).toEqual(['1']);
  });

  it('keeps the edit when the other side deleted the item', () => {
    const base = [login('1', 'Base')];
    const local = [login('1', 'Base', { deleted: 123 })];
    const remote = [login('1', 'Base', { password: 'fake-secret' })];
    expect(mergeLogins(local, remote, base).logins).toEqual([login('1', 'Base', { password: 'fake-secret' })]);
    expect(mergeLogins(remote, local, base).logins).toEqual([login('1', 'Base', { password: 'fake-secret' })]);
  });

  it('with no last synced copy keeps everything and deletes nothing', () => {
    const local = [login('1', 'Local')];
    const remote = [login('2', 'Remote'), login('1', 'Local edit', { password: 'changed' })];
    const result = mergeLogins(local, remote, null);
    expect(result.logins).toHaveLength(3);
    expect(result.logins.map((l) => l.title)).toContain('Local');
    expect(result.logins.map((l) => l.title)).toContain('Remote');
    expect(result.logins.some((l) => l.title.includes('conflict copy'))).toBe(true);
    expect(result.logins.every((l) => l.deleted === 0)).toBe(true);
    expect(result.conflicts).toEqual(['1']);
  });

  it('merges folder rename and folder delete', () => {
    expect(mergeFolder(folder('Two', []), folder('One', []), folder('One', [])).name).toBe('Two');
    expect(mergeFolder(folder('One', []), folder('Three', []), folder('One', [])).name).toBe('Three');
    const both = mergeFolder(folder('Two', []), folder('Three', []), folder('One', []));
    expect(both.name).toBe('Two');
    expect(both.folderConflict).toBe('Three (conflict copy)');

    const base = folder('One', [login('1', 'Base')]);
    const local = folder('One', [login('1', 'Base')], true);
    const remote = folder('One', [login('1', 'Base', { password: 'edit' })]);
    const kept = mergeFolder(local, remote, base);
    expect(kept.deleted).toBe(false);
    expect(kept.logins[0]?.password).toBe('edit');
  });

  it('applies a permanent trash purge unless the other side edited the item', () => {
    const base = [login('1', 'Base')];
    expect(mergeLogins([], base, base).logins).toEqual([]);
    const edited = [login('1', 'Base', { password: 'edit' })];
    expect(mergeLogins([], edited, base).logins).toEqual(edited);
    expect(mergeLogins(edited, [], base).logins).toEqual(edited);
  });

  it('merges item order', () => {
    const base = [login('1', 'Base', { order: { fav: 1 } })];
    expect(mergeLogins([login('1', 'Base', { order: { fav: 3 } })], base, base).logins[0]?.order).toEqual({ fav: 3 });
    const both = mergeLogins(
      [login('1', 'Base', { order: { fav: 3 } })],
      [login('1', 'Base', { order: { cat: 7 } })],
      base,
    );
    expect(both.logins).toHaveLength(2);
    expect(both.conflicts).toEqual(['1']);
  });
});
