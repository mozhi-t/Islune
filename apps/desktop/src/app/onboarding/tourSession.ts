import { createContext, type Dispatch } from 'react';
import { system, type Widget } from '../../pages/dashboard/layout';

export type TourPage =
  | 'home'
  | 'edit'
  | 'tools'
  | 'add'
  | 'replace'
  | 'remove'
  | 'close'
  | 'sidebar'
  | 'search'
  | 'notifications'
  | 'settings'
  | 'plugins'
  | 'sync'
  | 'privacy'
  | 'shortcuts'
  | 'done';

interface Snapshot {
  board: Widget[];
  id: string;
}

interface TourState {
  page: TourPage;
  added?: Snapshot;
  replaced?: Snapshot;
  menu?: { x: number; y: number };
  picking?: boolean;
}

type TourAction =
  | { type: 'go'; page: TourPage }
  | { type: 'menu'; id: string; x: number; y: number }
  | { type: 'pick' }
  | { type: 'dismiss' }
  | ({ type: 'choose' } & Snapshot)
  | { type: 'move'; board: Widget[] }
  | { type: 'remove'; id: string };

export interface TourSession {
  state: TourState;
  send: Dispatch<TourAction>;
}

export const startTour: TourState = { page: 'home' };
export const TourExitContext = createContext<(() => void) | undefined>(undefined);

export function practicing(page: TourPage) {
  return (
    page === 'tools' ||
    page === 'add' ||
    page === 'replace' ||
    page === 'remove' ||
    page === 'close'
  );
}

export function practiceSnapshot(state: TourState) {
  return state.page === 'replace'
    ? state.added
    : state.page === 'remove'
      ? state.replaced
      : undefined;
}

export function practiceAction(state: TourState) {
  if (state.page === 'remove') return 'remove';
  if (state.page !== 'replace') return;
  const tile = state.added?.board.find((widget) => widget.instanceId === state.added?.id);
  return tile?.pluginId === system && tile.widgetId === 'text' ? 'text' : 'replace';
}

// Keep the two practice snapshots out of the dashboard's undo stack and autosave queue.
// Going back restores the tile for that lesson, including its position after a drag.
export function tourReducer(state: TourState, action: TourAction): TourState {
  const tile = practiceSnapshot(state);
  switch (action.type) {
    case 'go':
      if (action.page === 'home' || action.page === 'edit') return { page: action.page };
      if (
        (action.page === 'replace' && !state.added) ||
        (action.page === 'remove' && !state.replaced)
      )
        return { page: 'add' };
      return { ...state, page: action.page, menu: undefined, picking: false };
    case 'menu':
      return tile?.id === action.id && !state.picking
        ? { ...state, menu: { x: action.x, y: action.y } }
        : state;
    case 'pick':
      return state.page === 'add' || (state.page === 'replace' && state.menu)
        ? { ...state, picking: true, menu: undefined }
        : state;
    case 'dismiss':
      return { ...state, picking: false, menu: undefined };
    case 'choose': {
      if (!state.picking) return state;
      const snapshot = { board: action.board, id: action.id };
      return state.page === 'add'
        ? { page: 'replace', added: snapshot }
        : { page: 'remove', added: state.added, replaced: snapshot };
    }
    case 'move':
      if (!tile || state.menu || state.picking) return state;
      return {
        ...state,
        [state.page === 'replace' ? 'added' : 'replaced']: { ...tile, board: action.board },
      };
    case 'remove':
      return state.page === 'remove' && tile?.id === action.id
        ? { ...state, page: 'close', menu: undefined }
        : state;
  }
}
