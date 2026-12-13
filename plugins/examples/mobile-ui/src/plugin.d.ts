declare type I32 = number;
declare type I64 = bigint;

declare module 'main' {
  export function load(): I32;
  export function save(): I32;
  export function render(): I32;
}

declare module 'extism:host' {
  interface user {
    islune_request(ptr: I64): I64;
  }
}
