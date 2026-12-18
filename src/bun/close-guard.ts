interface CloseHooks {
  prepare: () => Promise<boolean>;
  close: () => void;
  onError: (error: unknown) => void;
}

interface CloseState {
  approved: boolean;
  pending?: Promise<void>;
}

async function prepareClose(hooks: CloseHooks, state: CloseState) {
  await Promise.resolve();
  try {
    if (await hooks.prepare()) {
      state.approved = true;
      hooks.close();
    }
  } catch (error) {
    state.approved = false;
    hooks.onError(error);
  } finally {
    state.pending = undefined;
  }
}

export function createCloseGuard(hooks: CloseHooks) {
  const state: CloseState = { approved: false };
  return {
    request: () => {
      if (state.approved) {
        return true;
      }
      state.pending ??= prepareClose(hooks, state);
      return false;
    },
    approve: () => {
      state.approved = true;
    },
    reset: () => {
      state.approved = false;
    },
    settled: async () => state.pending,
  };
}
