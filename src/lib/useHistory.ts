/**
 * Undo/redo for a flat state object.
 *
 * Works because the artwork is a pure function of this state: restoring the values
 * restores the exact picture, so history never has to store bitmaps.
 *
 * Continuous edits (typing a title, dragging a slider) coalesce into one entry so a
 * single undo doesn't walk back one character at a time. Discrete actions (reseed,
 * switching engine) always get their own entry.
 */

import { useCallback, useReducer } from 'react';

/** Edits sharing a coalesce key within this window merge into one history entry. */
const COALESCE_MS = 700;
const LIMIT = 100;

type State<T> = {
  past: T[];
  present: T;
  future: T[];
  /** Coalesce key of the last edit, or null if the last change was a checkpoint. */
  lastKey: string | null;
  lastAt: number;
};

type Action<T> =
  | { type: 'set'; patch: Partial<T>; key: string | null; at: number }
  | { type: 'undo' }
  | { type: 'redo' };

function shallowEqual<T extends object>(a: T, b: T): boolean {
  return (Object.keys(a) as (keyof T)[]).every((k) => a[k] === b[k]);
}

function reducer<T extends object>(state: State<T>, action: Action<T>): State<T> {
  switch (action.type) {
    case 'set': {
      const next = { ...state.present, ...action.patch };
      // Ignore no-op writes; a controlled input re-emitting its value shouldn't
      // push a history entry you'd have to undo twice.
      if (shallowEqual(next, state.present)) return state;

      const coalesce =
        action.key !== null &&
        action.key === state.lastKey &&
        action.at - state.lastAt < COALESCE_MS;

      return {
        past: coalesce ? state.past : [...state.past, state.present].slice(-LIMIT),
        present: next,
        future: [],
        lastKey: action.key,
        lastAt: action.at,
      };
    }

    case 'undo': {
      if (state.past.length === 0) return state;
      return {
        past: state.past.slice(0, -1),
        present: state.past[state.past.length - 1],
        future: [state.present, ...state.future],
        // Clear the key so the next edit starts a fresh entry rather than merging
        // into the state we just restored.
        lastKey: null,
        lastAt: 0,
      };
    }

    case 'redo': {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      return {
        past: [...state.past, state.present],
        present: next,
        future: rest,
        lastKey: null,
        lastAt: 0,
      };
    }
  }
}

export type History<T> = {
  state: T;
  /**
   * Applies a patch. Pass a `coalesceKey` for continuous edits so consecutive
   * changes to the same control merge; omit it for discrete actions.
   */
  set: (patch: Partial<T>, coalesceKey?: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
};

export function useHistory<T extends object>(initial: T): History<T> {
  const [state, dispatch] = useReducer(reducer as (s: State<T>, a: Action<T>) => State<T>, {
    past: [],
    present: initial,
    future: [],
    lastKey: null,
    lastAt: 0,
  });

  const set = useCallback((patch: Partial<T>, coalesceKey?: string) => {
    dispatch({ type: 'set', patch, key: coalesceKey ?? null, at: performance.now() });
  }, []);

  return {
    state: state.present,
    set,
    undo: useCallback(() => dispatch({ type: 'undo' }), []),
    redo: useCallback(() => dispatch({ type: 'redo' }), []),
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
  };
}
