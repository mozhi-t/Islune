export * from '@excalidraw/excalidraw';
export type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from '@excalidraw/excalidraw/types';
export type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}
// The plugin protocol serves ui/ as the origin root, including bundled fonts.
if (typeof window !== 'undefined' && !window.EXCALIDRAW_ASSET_PATH) {
  window.EXCALIDRAW_ASSET_PATH = new URL('/excalidraw/', window.location.href).href;
}
