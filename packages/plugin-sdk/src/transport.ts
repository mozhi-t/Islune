import { PluginApiError } from './error';
import type { Json, UiNode } from '@islune/plugin-protocol';

interface ExtismEnvironment {
  Host: {
    getFunctions(): { islune_request(offset: bigint): bigint };
    inputString(): string;
    outputString(value: string): void;
  };
  Memory: {
    fromString(value: string): { offset: bigint };
    find(offset: bigint): { readString(): string };
  };
}
export function wasmTransport(request: string): string {
  const { Host, Memory } = globalThis as unknown as ExtismEnvironment;
  if (!Host || !Memory)
    throw new PluginApiError('HOST_UNAVAILABLE', 'The Islune host is unavailable.');
  const input = Memory.fromString(request);
  return Memory.find(Host.getFunctions().islune_request(input.offset)).readString();
}

export function input<T = Json>(): T {
  return JSON.parse((globalThis as unknown as ExtismEnvironment).Host.inputString() || 'null') as T;
}
export function output(value: Json | UiNode): void {
  (globalThis as unknown as ExtismEnvironment).Host.outputString(JSON.stringify(value));
}
