import { invoke } from '@tauri-apps/api/core';

const pending = new Map<string, Promise<unknown>>();

export function providerRead<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const key = JSON.stringify([command, args]);
  const existing = pending.get(key);
  if (existing) return existing as Promise<T>;

  const request = invoke<T>(command, args);
  pending.set(key, request);
  const clear = () => { pending.delete(key); };
  void request.then(clear, clear);
  return request;
}
