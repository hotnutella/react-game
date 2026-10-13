declare const __REACT_GAME_BUILD_ID__: string;

/** Replaced by webpack for each compilation; never inferred from Git or storage. */
export const BUILD_ID = typeof __REACT_GAME_BUILD_ID__ === 'string'
  ? __REACT_GAME_BUILD_ID__ : 'unbundled';
