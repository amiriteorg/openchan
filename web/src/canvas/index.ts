import { lazy } from 'react';

/**
 * Canvas engine entry. The editor (Excalidraw, its CSS and fonts) is a separate
 * chunk loaded on first use: render <CanvasEditor/> inside <Suspense>.
 */
export const CanvasEditor = lazy(() => import('./CanvasEditor'));
export type { CanvasEditorProps } from './CanvasEditor';
export {
  canvasAdmin,
  canvasHref,
  canvasSettings,
  listCanvases,
  sessionId,
  canvasKey,
  createCanvas,
  forgetCanvas,
  getCanvas,
  myCanvases,
  parseCanvasHash,
  rememberCanvas,
  threadCanvasId,
  type CanvasAdminAction,
  type CanvasListing,
  type CanvasVisibility,
  type CanvasImage,
  type CanvasState,
  type MyCanvas,
} from './client';
