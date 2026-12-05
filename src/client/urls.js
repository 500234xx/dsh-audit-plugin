// @ts-check
/**
 * Capability and origin-relative URL helpers shared by DSH Web (`/user/<username>/`)
 * and DSH Desktop (`/`). Never hardcode container root paths for Host endpoints.
 */

const USER_SUBPATH_RE = /^\/user\/([^/]+)(?:\/|$)/;

/**
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function webUsername(loc = globalThis.location) {
  const pathname = typeof loc?.pathname === 'string' ? loc.pathname : '';
  const raw = USER_SUBPATH_RE.exec(pathname)?.[1];
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function userSubpathPrefix(loc = globalThis.location) {
  const pathname = typeof loc?.pathname === 'string' ? loc.pathname : '';
  const raw = USER_SUBPATH_RE.exec(pathname)?.[1];
  return raw ? `/user/${raw}` : '';
}

/**
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {boolean}
 */
export function isWebSubpathMode(loc = globalThis.location) {
  return Boolean(userSubpathPrefix(loc));
}

/**
 * @param {string} [subpath]
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function hostApiUrl(subpath = 'data', loc = globalThis.location) {
  const clean = String(subpath || 'data').replace(/^\/+/, '');
  return `${userSubpathPrefix(loc)}/api/audit-desktop/${clean}`;
}

/**
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function demoProjectApiUrl(loc = globalThis.location) {
  return hostApiUrl('demo-project', loc);
}

/**
 * @param {string} [subpath]
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function libraryApiUrl(subpath = 'tree', loc = globalThis.location) {
  const clean = String(subpath || 'tree').replace(/^\/+/, '');
  return `${userSubpathPrefix(loc)}/api/dsh-web-library/${clean}`;
}

/**
 * @param {string} [subpath]
 * @returns {string}
 */
export function sharedApiUrl(subpath = '') {
  const clean = String(subpath || '').replace(/^\/+/, '');
  return clean ? `/services/platform/apps/audit/api/shared/${clean}` : '/services/platform/apps/audit/api/shared';
}

/**
 * @returns {string}
 */
export function platformRestartUrl() {
  return '/services/platform/api/instance/restart';
}
