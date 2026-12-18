import { useCallback, useSyncExternalStore } from 'react';
import { createWorkspaceStore } from './workspace-store.js';

const key = 'zhikan.workspace';
export const workspace = localStorage.getItem(key) || Array.from(
  crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0'),
).join('');
localStorage.setItem(key, workspace);

const store = createWorkspaceStore(sessionStorage, 'zhikan.draft.' + workspace);
export const resetUploadDraft = () => store.resetUpload();

export function useWorkspaceState(key, initial) {
  const value = useSyncExternalStore(store.subscribe, () => store.get(key, initial));
  const setValue = useCallback(next => store.set(key, next, initial), [key]);
  return [value, setValue];
}
