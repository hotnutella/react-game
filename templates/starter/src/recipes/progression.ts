/** Starter-only progression recipe; not an engine API or a persistence format. */
export interface ProgressionRecipeConfig {
  /** Integer 1..6: the existing garden has room for at most six flowers. */
  readonly goal: number;
  /** null keeps unlimited pulses; integer 1..9 enables a refillable light supply. */
  readonly chargeCapacity: number | null;
}

export interface ProgressionState {
  readonly progress: number;
  readonly charges: number | null;
}

export type ProgressionAction = 'pulse' | 'gather' | 'reset';

/**
 * Configure once before mounting, then use initialState/reduce with React state.
 * A pulse advances one step and spends one charge when charges are enabled.
 * Gather restores one charge up to capacity; completion blocks both actions.
 * Reset starts at zero progress and full capacity (or null for unlimited pulses).
 * State belongs to this recipe instance: changing configuration requires a new
 * round/remount. No timers, persistence, automatic refill or external effects.
 */
export function createProgressionRecipe(input: ProgressionRecipeConfig) {
  const { goal, chargeCapacity } = input;
  if (!Number.isInteger(goal) || goal < 1 || goal > 6) {
    throw new Error('Progression goal must be an integer from 1 to 6');
  }
  if (chargeCapacity !== null &&
      (!Number.isInteger(chargeCapacity) || chargeCapacity < 1 || chargeCapacity > 9)) {
    throw new Error('Charge capacity must be null or an integer from 1 to 9');
  }
  // Capture primitives so later mutation of the caller's config cannot change a round.
  const config: ProgressionRecipeConfig = Object.freeze({ goal, chargeCapacity });
  const initialState = (): ProgressionState => ({ progress: 0, charges: chargeCapacity });
  const isComplete = (state: ProgressionState): boolean => state.progress >= goal;
  const canPulse = (state: ProgressionState): boolean => !isComplete(state) &&
    (chargeCapacity === null || (state.charges !== null && state.charges > 0));
  const canGather = (state: ProgressionState): boolean => !isComplete(state) &&
    chargeCapacity !== null && state.charges !== null && state.charges < chargeCapacity;

  const reduce = (state: ProgressionState, action: ProgressionAction): ProgressionState => {
    switch (action) {
      case 'reset':
        return initialState();
      case 'pulse':
        return canPulse(state)
          ? { progress: state.progress + 1, charges: state.charges === null ? null : state.charges - 1 }
          : state;
      case 'gather':
        return canGather(state) ? { ...state, charges: state.charges! + 1 } : state;
      default:
        return state;
    }
  };

  return Object.freeze({ config, initialState, reduce, isComplete, canPulse, canGather });
}
