import { useEffect, useMemo, useReducer, useRef } from 'react';

export type DraftDependency = {
  id: string;
  version: number;
  revoked?: boolean;
  invalidateOnChange?: boolean;
};

type Editing<T> = {
  basis: T;
  dependencies: readonly DraftDependency[];
  operationId: string;
  controller: AbortController;
  dirty: boolean;
  busy: boolean;
};

// One editing session owns its frozen basis, retries and request lifetime.
// Ordinary concurrent updates keep the draft's old version for server conflict detection.
export function useWorkflowDraft<T>(onDirty: (dirty: boolean) => void) {
  const [, render] = useReducer(value => value + 1, 0);
  const changed = useRef(onDirty); changed.current = onDirty;
  const mounted = useRef(true);
  const state = useRef<Editing<T> | null>(null);
  const error = useRef('');
  const editor = useMemo(() => {
    const notify = () => { if (mounted.current) render(); };
    function close() {
      state.current?.controller.abort();
      state.current = null;
      error.current = '';
      changed.current(false);
      notify();
    }
    return {
      get basis() { return state.current?.basis; },
      get active() { return state.current !== null; },
      get dirty() { return state.current?.dirty ?? false; },
      get busy() { return state.current?.busy ?? false; },
      get error() { return error.current; },
      begin(basis: T, dependencies: readonly DraftDependency[] = []) {
        state.current?.controller.abort();
        state.current = { basis, dependencies, operationId: crypto.randomUUID(), controller: new AbortController(), dirty: false, busy: false };
        error.current = '';
        changed.current(false);
        notify();
      },
      change(dependencies?: readonly DraftDependency[]) {
        const draft = state.current;
        if (!draft || draft.busy) return;
        if (dependencies) draft.dependencies = dependencies.map(next => draft.dependencies.find(old => old.id === next.id) ?? next);
        draft.dirty = true;
        draft.operationId = crypto.randomUUID();
        changed.current(true);
        notify();
      },
      close,
      cancel(message: string) {
        if (state.current?.busy || (state.current?.dirty && !window.confirm(message))) return false;
        close();
        return true;
      },
      reconcile(current: readonly DraftDependency[]) {
        const revoked = state.current?.dependencies.some(previous => {
          const next = current.find(item => item.id === previous.id);
          return !next || (previous.invalidateOnChange && next.version !== previous.version)
            || (next.revoked && (!previous.revoked || next.version !== previous.version));
        });
        if (revoked) close();
        return !!revoked;
      },
      async submit<R>(save: (context: { basis: T; dependencies: readonly DraftDependency[]; operationId: string; signal: AbortSignal }) => Promise<R>, onSaved: (result: R) => void) {
        const draft = state.current;
        if (!draft || draft.busy) return;
        draft.busy = true; error.current = ''; notify();
        try {
          const result = await save({ basis: draft.basis, dependencies: draft.dependencies, operationId: draft.operationId, signal: draft.controller.signal });
          if (!mounted.current || state.current !== draft || draft.controller.signal.aborted) return;
          close();
          onSaved(result);
        } catch (reason) {
          if (mounted.current && state.current === draft && !draft.controller.signal.aborted) {
            error.current = reason instanceof Error ? reason.message : '保存失败，请重试';
          }
        } finally {
          if (state.current === draft) { draft.busy = false; notify(); }
        }
      },
    };
  }, []);
  useEffect(() => {
    mounted.current = true;
    // StrictMode reconnects effects without discarding the editing session.
    // Replace the request lifetime so an aborted, older save cannot finish it.
    const draft = state.current;
    if (draft?.controller.signal.aborted) {
      state.current = { ...draft, controller: new AbortController(), busy: false };
      changed.current(draft.dirty);
      render();
    }
    return () => {
      mounted.current = false;
      state.current?.controller.abort();
      changed.current(false);
    };
  }, [editor]);
  return editor;
}
