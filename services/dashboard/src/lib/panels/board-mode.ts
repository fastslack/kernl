/**
 * How a board is seen — the flat board or the 3D track — is one choice for every board, kept in this browser. Until
 * the operator picks, it is the track. A shortcut to the 3D flow picks the track, as the toggle would.
 */
export type BoardMode = 'board' | 'track';

export const BOARD_MODE_KEY = 'kernl.panels.boardMode';

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // private mode, or no browser
  }
}

export function boardMode(store: Pick<Storage, 'getItem'> | null = browserStorage()): BoardMode {
  try {
    return store?.getItem(BOARD_MODE_KEY) === 'board' ? 'board' : 'track';
  } catch {
    return 'track'; // private mode
  }
}

export function pickBoardMode(mode: BoardMode, store: Pick<Storage, 'setItem'> | null = browserStorage()): void {
  try {
    store?.setItem(BOARD_MODE_KEY, mode);
  } catch {
    /* private mode */
  }
}
