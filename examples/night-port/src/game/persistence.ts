import { applyAction, createInitialState, isValidState } from './rules';
import type { ActionResult, GameAction, GameState } from './rules';
import { NIGHT_PORT_CONFIG } from './config';
import type { GameContent } from './config';

export const SAVE_KEY = NIGHT_PORT_CONFIG.saveKey;
export const SAVE_VERSION = 2;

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

/** Version 1 has only cargo jobs. Migration adds identity without changing paid work. */
function migrateLegacyState(state: unknown): unknown {
  if (!state || typeof state !== 'object' || Array.isArray(state) || !('jobs' in state)
    || !Array.isArray(state.jobs)) return state;
  return {
    ...state,
    specialGoods: 'specialGoods' in state ? state.specialGoods : 0,
    jobs: state.jobs.map((job: unknown) => {
      if (!job || typeof job !== 'object' || Array.isArray(job)) return job;
      // A version-1 save cannot contain another recipe. Do not reinterpret unknown data.
      if ('recipeId' in job && job.recipeId !== 'cargo') return { ...job, recipeId: 'invalid-legacy-recipe' };
      return { ...job, recipeId: 'cargo' };
    }),
  };
}

function decodeSave(raw: string, content: GameContent): DecodedSave {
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
  if (saved.version !== 1 && saved.version !== SAVE_VERSION) {
    return { error: {
      code: 'unsupported-version',
      message: 'Saved progress uses an unsupported version. Keep it, or explicitly reset progress.',
      raw,
    } };
  }
  const state = 'state' in saved ? (saved.version === 1 ? migrateLegacyState(saved.state) : saved.state) : undefined;
  if (!isValidState(state, content)) {
    return { error: {
      code: 'invalid-save',
      message: 'Saved progress contains invalid game data. Keep it and retry, or explicitly reset progress.',
      raw,
    } };
  }
  return { state };
}

/** Saves successful actions before exposing their state to the player interface. */
export class GameSession {
  private currentState: GameState;
  private snapshot: string | null | undefined;
  private loaded = false;
  private loadError: PersistenceError | undefined;

  readonly saveKey: string;

  constructor(
    private readonly getStorage: () => SaveStorage = () => window.localStorage,
    readonly content: GameContent = NIGHT_PORT_CONFIG,
  ) {
    this.currentState = createInitialState(content);
    this.saveKey = content.saveKey;
  }

  get state(): GameState {
    return this.currentState;
  }

  get status(): { readonly loaded: boolean; readonly error?: PersistenceError } {
    return { loaded: this.loaded, ...(this.loadError ? { error: { ...this.loadError } } : {}) };
  }

  /** Loading is read-only, including first launch and damaged or unknown saves. */
  load(): SessionResult {
    let raw: string | null;
    try {
      raw = this.getStorage().getItem(this.saveKey);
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
      this.currentState = createInitialState(this.content);
    } else {
      const decoded = decodeSave(raw, this.content);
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
    const result = applyAction(this.currentState, action, now, this.content);
    if (!result.ok) return result;
    return this.persist(result.state, result.message);
  }

  /** Call only after the player explicitly confirms replacing their progress. */
  reset(): SessionResult {
    if (this.snapshot === undefined) return this.failure(this.loadError ?? {
      code: 'not-loaded',
      message: 'Load saved progress before resetting it.',
    });
    return this.persist(createInitialState(this.content), 'Progress reset. A new harbor is ready.');
  }

  private persist(nextState: GameState, message: string): SessionResult {
    let storage: SaveStorage;
    let latest: string | null;
    try {
      storage = this.getStorage();
      latest = storage.getItem(this.saveKey);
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
      storage.setItem(this.saveKey, raw);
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
    this.loadError = error;
    return { ok: false, state: this.currentState, message: error.message, error };
  }
}
