/** Explicit diagnostic data must consist only of bounded JSON values. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Validate without invoking getters/toJSON, then return a detached value. */
export function copyDiagnosticValue(value: unknown): JsonValue {
  const seen = new Set<object>();
  let entries = 0;
  let characters = 0;
  const visit = (item: unknown, depth: number): JsonValue => {
    if (++entries > 5000 || depth > 20) throw new Error('Diagnostic data exceeds the entry or depth limit');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new Error('Diagnostic numbers must be finite');
      return item;
    }
    if (typeof item === 'string') {
      characters += item.length;
      if (characters > 65536) throw new Error('Diagnostic data exceeds the text limit');
      return item;
    }
    if (typeof item !== 'object') throw new Error('Diagnostic data must contain only JSON values');
    if (seen.has(item)) throw new Error('Diagnostic data must not contain cycles');
    const array = Array.isArray(item);
    if (!array && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
      throw new Error('Diagnostic data must use plain objects and arrays');
    }
    seen.add(item);
    const output: JsonValue[] | { [key: string]: JsonValue } = array ? [] : {};
    const descriptors = Object.getOwnPropertyDescriptors(item);
    if (Object.getOwnPropertySymbols(item).length) throw new Error('Diagnostic data must not contain symbol keys');
    if (array && (item as unknown[]).length > 5000) throw new Error('Diagnostic data exceeds the entry limit');
    const keys = array ? Array.from({ length: (item as unknown[]).length }, (_, index) => String(index)) : Object.keys(descriptors);
    if (keys.length > 5000) throw new Error('Diagnostic data exceeds the entry limit');
    for (const key of keys) {
      const descriptor = descriptors[key];
      if (!descriptor || !('value' in descriptor)) throw new Error('Diagnostic data must not contain getters or sparse arrays');
      if (!descriptor.enumerable) throw new Error('Diagnostic object properties must be enumerable');
      characters += key.length;
      if (characters > 65536) throw new Error('Diagnostic data exceeds the text limit');
      // Define own properties so the JSON key __proto__ cannot alter the copy.
      Object.defineProperty(output, key, { value: visit(descriptor.value, depth + 1), enumerable: true, writable: true, configurable: true });
    }
    if (array && Object.keys(descriptors).some(key => key !== 'length' && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= (item as unknown[]).length))) {
      throw new Error('Diagnostic arrays cannot contain named properties');
    }
    seen.delete(item);
    return output;
  };
  const copy = visit(value, 0);
  if (JSON.stringify(copy).length > 65536) throw new Error('Diagnostic data exceeds the serialized size limit');
  return copy;
}
