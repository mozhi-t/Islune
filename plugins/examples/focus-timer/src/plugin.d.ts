declare type I32 = number;
declare type I64 = bigint;
declare module 'main' {
  export function activate(): I32;
  export function render(): I32;
  export function render_history(): I32;
  export function render_settings(): I32;
  export function search_sessions(): I32;
  export function start(): I32;
  export function pause(): I32;
  export function reset(): I32;
  export function complete(): I32;
  export function handle_event(): I32;
}
declare module 'extism:host' {
  interface user {
    islune_request(ptr: I64): I64;
  }
}
