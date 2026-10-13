import { applyAction, createInitialState, isValidState } from './rules';
import type { ActionResult, GameAction, GameState } from './rules';

export const SAVE_KEY = 'night-port.save';
export const SAVE_VERSION = 1;

export interface SaveStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PersistenceError {
  readonly code: 'unavailable' | 'invalid-save' | 'unsupported-version' | 'conflict' | 'not-loaded';
  readonly message: string;
  /** The exact stored content, when it could be read. Loading never replaces it. */
  readonly raw?: string | null;
}

export interface SessionResult extends ActionResult {
  readonly error?: PersistenceError;
  readonly source?: 'new' | 'saved';
}

type DecodedSave = { readonly state: GameState } | { readonly error: PersistenceError };

function decodeSave(raw: string): DecodedSave {
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return { error: {
      code: 'invalid-save',
      message: 'Saved progress cannot be read. Keep it and retry, or explicitly reset progress.',
      raw,
    } };
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved) || !('version' in saved)) {
    return { error: {
      code: 'invalid-save',
      message: 'Saved progress has an invalid format. Keep it and retry, or explicitly reset progress.',
      raw,
    } };
  }
  if (saved.version !== SAVE_VERSION) {
    return { error: {
      code: 'unsupported-version',
      message: 'Saved progress uses an unsupported version. Keep it, or explicitly reset progress.',
      raw,
    } };
  }
  if (!('state' in saved) || !isValidState(saved.state)) {
    return { error: {
      code: 'invalid-save',
      message: 'Saved progress contains invalid game data. Keep it and retry, or explicitly reset progress.',
      raw,
    } };
  }
  return { state: saved.state };
}

/** Saves successful actions before exposing their state to the player interface. */
export class GameSession {
  private currentState = createInitialState();
  private snapshot: string | null | undefined;
  private loaded = false;
  private loadError: PersistenceError | undefined;

  constructor(private readonly getStorage: () => SaveStorage = () => window.localStorage) {}

  get state(): GameState {
    return this.currentState;
  }

  /** Loading is read-only, including first launch and damaged or unknown saves. */
  load(): SessionResult {
    let raw: string | null;
    try {
      raw = this.getStorage().getItem(SAVE_KEY);
    } catch {
      this.snapshot = undefined;
      this.loaded = false;
      this.loadError = {
        code: 'unavailable',
        message: 'Saved progress is unavailable. Allow browser storage and retry loading.',
      };
      return this.failure(this.loadError);
    }
    this.snapshot = raw;
    if (raw === null) {
      this.currentState = createInitialState();
    } else {
      const decoded = decodeSave(raw);
      if ('error' in decoded) {
        this.loaded = false;
        this.loadError = decoded.error;
        return this.failure(decoded.error);
      }
      this.currentState = decoded.state;
    }
    this.loaded = true;
    this.loadError = undefined;
    return {
      ok: true,
      state: this.currentState,
      message: raw === null ? 'A new harbor is ready. Progress saves after each action.' : 'Saved progress restored.',
      source: raw === null ? 'new' : 'saved',
    };
  }

  dispatch(action: GameAction, now: number): SessionResult {
    if (!this.loaded) return this.failure(this.loadError ?? {
      code: 'not-loaded',
      message: 'Load saved progress before playing.',
    });
    const result = applyAction(this.currentState, action, now);
    if (!result.ok) return result;
    return this.persist(result.state, result.message);
  }

  /** Call only after the player explicitly confirms replacing their progress. */
  reset(): SessionResult {
    if (this.snapshot === undefined) return this.failure(this.loadError ?? {
      code: 'not-loaded',
      message: 'Load saved progress before resetting it.',
    });
    return this.persist(createInitialState(), 'Progress reset. A new harbor is ready.');
  }

  private persist(nextState: GameState, message: string): SessionResult {
    let storage: SaveStorage;
    let latest: string | null;
    try {
      storage = this.getStorage();
      latest = storage.getItem(SAVE_KEY);
    } catch {
      return this.failure({
        code: 'unavailable',
        message: 'Progress could not be checked. No action was applied. Allow browser storage and retry.',
      });
    }
    // This detects an already stale tab; localStorage does not provide a cross-tab transaction.
    if (latest !== this.snapshot) {
      this.loaded = false;
      this.loadError = {
        code: 'conflict',
        message: 'Saved progress changed in another tab. Load the latest progress before continuing.',
        raw: latest,
      };
      return this.failure(this.loadError);
    }
    const raw = JSON.stringify({ version: SAVE_VERSION, state: nextState });
    try {
      storage.setItem(SAVE_KEY, raw);
    } catch {
      return this.failure({
        code: 'unavailable',
        message: 'Progress could not be saved. No action was applied. Free browser storage and retry.',
        raw: this.snapshot,
      });
    }
    this.currentState = nextState;
    this.snapshot = raw;
    this.loaded = true;
    this.loadError = undefined;
    return { ok: true, state: this.currentState, message };
  }

  private failure(error: PersistenceError): SessionResult {
    return { ok: false, state: this.currentState, message: error.message, error };
  }
}
