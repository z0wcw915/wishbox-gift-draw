/**
 * Firebase Web App Configuration Loader.
 *
 * Priority order:
 * 1. Saved user override in localStorage (via the in-app "Connect Firebase" modal)
 * 2. Static config filled in below (`STATIC_FIREBASE_CONFIG`)
 * 3. Automatic Firebase Hosting config at `/__/firebase/init.json` when deployed
 * 4. Otherwise falls back cleanly to Local Demo Mode so the app works immediately.
 */

export const FIREBASE_CONFIG_STORAGE_KEY = 'wishbox_firebase_config_v1';

/**
 * Optional: Paste your Firebase Web App config directly here when self-hosting.
 * Run `npx -y firebase-tools@latest apps:sdkconfig WEB <APP_ID>` to retrieve it.
 */
export const STATIC_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyCc3r3wdv9cemYs7uUAcXdTq6ran2vnNXA',
  authDomain: 'wishbox-gift-draw.firebaseapp.com',
  projectId: 'wishbox-gift-draw',
  storageBucket: 'wishbox-gift-draw.firebasestorage.app',
  messagingSenderId: '607609231468',
  appId: '1:607609231468:web:c514308b710b0deb5b6049',
  measurementId: 'G-WFT0K9PGDX',
};

export function isValidFirebaseConfig(cfg) {
  return Boolean(
    cfg &&
      typeof cfg === 'object' &&
      typeof cfg.apiKey === 'string' &&
      cfg.apiKey.trim().length > 10 &&
      typeof cfg.projectId === 'string' &&
      cfg.projectId.trim().length > 2 &&
      typeof cfg.appId === 'string' &&
      cfg.appId.trim().length > 6
  );
}

/**
 * Parse either strict JSON or a copied JS firebaseConfig object snippet.
 */
export function parseFirebaseConfigInput(rawText) {
  const text = String(rawText || '').trim();
  if (!text) {
    throw new Error('Please paste your Firebase config object.');
  }

  // Extract first {...} block if user pasted `const firebaseConfig = { ... };`
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Could not find a config object enclosed in { ... }.');
  }
  const block = text.slice(start, end + 1);

  try {
    const parsed = JSON.parse(block);
    if (!isValidFirebaseConfig(parsed)) {
      throw new Error('Config must include apiKey, projectId, and appId.');
    }
    return parsed;
  } catch {
    // Convert relaxed JS object literal keys/single quotes to JSON safely
    const normalized = block
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*:/g, '$1"$2":')
      .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, '"$1"')
      .replace(/,\s*([}\]])/g, '$1');

    let parsed;
    try {
      parsed = JSON.parse(normalized);
    } catch {
      throw new Error('Invalid config syntax. Paste valid JSON or the Firebase SDK config object.');
    }

    if (!isValidFirebaseConfig(parsed)) {
      throw new Error('Config must include valid apiKey, projectId, and appId fields.');
    }
    return parsed;
  }
}

export function getSavedFirebaseConfig() {
  try {
    const raw = localStorage.getItem(FIREBASE_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidFirebaseConfig(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveFirebaseConfig(config) {
  localStorage.setItem(FIREBASE_CONFIG_STORAGE_KEY, JSON.stringify(config));
}

export function clearSavedFirebaseConfig() {
  localStorage.removeItem(FIREBASE_CONFIG_STORAGE_KEY);
}

/**
 * Resolve active Firebase config from localStorage, static file, or Firebase Hosting init.json.
 */
export async function resolveFirebaseConfig() {
  const saved = getSavedFirebaseConfig();
  if (saved) return { config: saved, source: 'local' };

  if (isValidFirebaseConfig(STATIC_FIREBASE_CONFIG)) {
    return { config: STATIC_FIREBASE_CONFIG, source: 'static' };
  }

  // When deployed to Firebase Hosting, /__/firebase/init.json is served automatically.
  // Skip on github.io and local preview hosts to avoid unnecessary 404 console noise.
  const host = window.location.hostname || '';
  const skipHostingInit =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.github.io');

  if (!skipHostingInit) {
    try {
      const res = await fetch('/__/firebase/init.json', { cache: 'no-store' });
      if (res.ok) {
        const hostingCfg = await res.json();
        if (isValidFirebaseConfig(hostingCfg)) {
          return { config: hostingCfg, source: 'hosting' };
        }
      }
    } catch {
      // Not on Firebase Hosting; fall back to Demo Mode.
    }
  }

  return { config: null, source: 'demo' };
}
