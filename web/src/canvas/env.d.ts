// Vite asset-URL imports used by the canvas chunk (the web tsconfig loads no vite/client types).
declare module '*.css?url' {
  const url: string;
  export default url;
}

interface Window {
  EXCALIDRAW_ASSET_PATH?: string | string[];
}
