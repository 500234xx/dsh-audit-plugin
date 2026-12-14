// @ts-check
/**
 * Capability and origin-relative URL helpers shared by DSH Web (`/user/<username>/`)
 * and DSH Desktop (`/`). Never hardcode container root paths for Host endpoints.
 */

const USER_SUBPATH_RE = /^\/user\/([^/]+)(?:\/|$)/;

export const MANAGED_SHARED_API_BASE = '/services/platform/apps/audit/api/shared';
export const OVERLAY_SHARED_API_BASE = '/services/audit/api/shared';
export const SHARED_API_BASES = /** @type {const} */ ([MANAGED_SHARED_API_BASE, OVERLAY_SHARED_API_BASE]);

/** @type {string} */
let activeSharedApiBase = MANAGED_SHARED_API_BASE;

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
export function checklistPreviewApiUrl(loc = globalThis.location) {
  return hostApiUrl('checklist-preview', loc);
}

/**
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function checklistTemplateDownloadUrl(loc = globalThis.location) {
  return `${hostApiUrl('download', loc)}?kind=template`;
}

/**
 * @param {Record<string, string>} params
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function evidenceFileApiUrl(params, loc = globalThis.location) {
  return `${hostApiUrl('evidence-file', loc)}?${new URLSearchParams(params)}`;
}

/**
 * @param {Record<string, string>} params
 * @param {{ pathname?: string } | null | undefined} [loc]
 * @returns {string}
 */
export function supplementUploadApiUrl(params, loc = globalThis.location) {
  return `${hostApiUrl('supplement', loc)}?${new URLSearchParams(params)}`;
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
 * @param {string} [base]
 * @returns {string}
 */
export function sharedApiUrl(subpath = '', base = activeSharedApiBase) {
  const clean = String(subpath || '').replace(/^\/+/, '');
  const prefix = String(base || MANAGED_SHARED_API_BASE).replace(/\/+$/, '');
  return clean ? `${prefix}/${clean}` : prefix;
}

/**
 * Return Mode A (`/services/platform/apps/audit/api/shared`) and Mode B (`/services/audit/api/shared`)
 * candidate URLs ordered with the most recently verified gateway first.
 * @param {string} [subpath]
 * @returns {string[]}
 */
export function sharedApiCandidates(subpath = '') {
  const primary = SHARED_API_BASES.includes(/** @type {any} */ (activeSharedApiBase))
    ? activeSharedApiBase
    : MANAGED_SHARED_API_BASE;
  const orderedBases = [primary, ...SHARED_API_BASES.filter(item => item !== primary)];
  return orderedBases.map(base => sharedApiUrl(subpath, base));
}

/**
 * Remember whichever Mode A / Mode B shared gateway responded cleanly.
 * @param {string} matchedUrl
 * @returns {string}
 */
export function rememberSharedApiBase(matchedUrl) {
  const clean = String(matchedUrl || '').trim();
  for (const base of SHARED_API_BASES) {
    if (clean === base || clean.startsWith(`${base}/`) || clean.startsWith(`${base}?`)) {
      activeSharedApiBase = base;
      break;
    }
  }
  return activeSharedApiBase;
}

export function resetSharedApiBase() {
  activeSharedApiBase = MANAGED_SHARED_API_BASE;
}

/**
 * @returns {string}
 */
export function platformRestartUrl() {
  return '/services/platform/api/instance/restart';
}

/**
 * Strip 16-char hex content-hash snapshot prefixes (`<16hex>_<originalName>`) from display strings.
 * @param {string} raw
 * @returns {string}
 */
export function stripSnapshotHashPrefix(raw) {
  return String(raw || '').replace(/\b[0-9a-f]{16}_/gi, '');
}
