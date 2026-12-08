declare module "utif" {
  export function decode(buf: ArrayBuffer | Uint8Array): { width: number; height: number; [k: string]: unknown }[];
  export function decodeImage(buf: ArrayBuffer | Uint8Array, ifd: unknown): void;
  export function toRGBA8(ifd: unknown): Uint8Array;
}
