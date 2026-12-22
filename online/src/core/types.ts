export type Theme = 'ink' | 'fog';
export type Status = 'setup' | 'locked' | 'open';

export interface Login {
  title: string;
  username: string;
  password: string;
  website: string;
  note: string;
  category: string;
  favorite: boolean;
  order: Record<string, number>;
  deleted: number;
  id: string;
  updated: number;
}

export interface Item extends Login {
  file: string;
}

export interface FolderInfo {
  file: string;
  name: string;
  state: 'open' | 'other';
  count: number | null;
  updated: number;
}

export interface DeletedFolder {
  file: string;
  name: string;
  deleted: number;
}

export interface Settings {
  theme: Theme;
  lockMinutes: number;
  navOrder: string[];
  catOrder: string[];
}

export interface ServerState {
  status: Status;
  folders: FolderInfo[];
  deletedFolders: DeletedFolder[];
  items: Item[];
  settings: Settings;
}

export type ApiResult = Partial<ServerState> & {
  ok: boolean;
  error?: string;
  locked?: boolean;
  autoLocked?: boolean;
  item?: Item;
  file?: string | null;
  cancelled?: boolean;
  /** Imported folder names, and how many files were not kevu files. */
  added?: string[];
  rejected?: number;
  name?: string;
  token?: string;
};
