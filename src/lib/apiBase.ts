/**
 * API base resolution.
 *
 * In the browser the API lives on the same origin ('/api/...'). Inside the
 * Android APK the web UI is bundled locally, so API + image proxy requests are
 * pointed at a server address the user chooses (stored in localStorage). On an
 * Android emulator the host machine is reachable at 10.0.2.2, so that is the
 * default until the user enters their own server URL.
 */

const STORAGE_KEY = 'openchan.apiBase';
const EMULATOR_DEFAULT = 'http://10.0.2.2:5173';

declare global {
  interface Window {
    Capacitor?: { isNativePlatform?: () => boolean };
    __OPENCHAN_API_BASE__?: string;
  }
}

export function isNativeApp(): boolean {
  try {
    return !!window.Capacitor?.isNativePlatform?.();
  } catch {
    return false;
  }
}

export function normalizeApiBase(raw: string): string {
  let value = raw.trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  return value.replace(/\/+$/, '').slice(0, 220);
}

export function getStoredApiBase(): string {
  try {
    return normalizeApiBase(localStorage.getItem(STORAGE_KEY) ?? '');
  } catch {
    return '';
  }
}

export function getApiBase(): string {
  const stored = getStoredApiBase();
  if (stored) return stored;
  if (typeof window === 'undefined') return '';
  const injected = normalizeApiBase(window.__OPENCHAN_API_BASE__ ?? '');
  if (injected) return injected;
  if (!isNativeApp()) return '';
  // Bundled app running inside Capacitor (origin is https://localhost).
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = normalizeApiBase(params.get('api') ?? '');
    if (fromQuery) {
      setApiBase(fromQuery);
      return fromQuery;
    }
  } catch {
    // ignore
  }
  return EMULATOR_DEFAULT;
}

export function setApiBase(raw: string): string {
  const value = normalizeApiBase(raw);
  try {
    if (value) localStorage.setItem(STORAGE_KEY, value);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore quota errors
  }
  return value;
}

/** Prefix an absolute API path with the configured base (same-origin in browser). */
export function apiUrl(path: string): string {
  const base = getApiBase();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}
