// @ts-check
/**
 * Capability and origin-relative URL helpers shared by DSH Web (`/user/<username>/`)
 * and DSH Desktop (`/`). Never hardcode container root paths for Host endpoints.
 */

const USER_SUBPATH_RE = /^(\/user\/[^/]+)(?:\/|$)/;

/**
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function userSubpathPrefix(loc = globalThis.location) {
  const pathname = typeof loc?.pathname === 'string' ? loc.pathname : '';
  const match = USER_SUBPATH_RE.exec(pathname);
  return match?.[1] ?? '';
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
 * @param {string} [subpath]
 * @returns {string}
 */
export function sharedApiUrl(subpath = '') {
  const clean = String(subpath || '').replace(/^\/+/, '');
  return clean ? `/services/platform/apps/audit/api/shared/${clean}` : '/services/platform/apps/audit/api/shared';
}
