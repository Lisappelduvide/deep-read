export const USER_MANAGEMENT_PATH = "/admin/users";
export const DEFAULT_LOGIN_PATH = "/";
export const FORBIDDEN_PATH = "/forbidden";

const READING_NAVIGATION = [
  { path: "/", label: "Home", icon: "home" },
  { path: "/articles", label: "Articles", icon: "articles" },
  { path: "/vocabulary", label: "Vocabulary", icon: "vocabulary" },
  { path: "/highlight", label: "Highlight", icon: "highlight" },
];

const ADMINISTRATION_NAVIGATION = [
  { path: "/", label: "Home", icon: "home" },
  { path: USER_MANAGEMENT_PATH, label: "User Management", icon: "users" },
];

const READING_ROLES = new Set(["user", "guest"]);
const VALID_APP_ROLES = new Set(["user", "guest", "administrator"]);

/** Only these roles may read articles, vocabulary and article details. */
export function isReadingRole(role) {
  return typeof role === "string" && READING_ROLES.has(role);
}

/** A role the application actually recognises; no implicit default applies. */
export function isValidAppRole(role) {
  return typeof role === "string" && VALID_APP_ROLES.has(role);
}

export function getNavigationItems(role) {
  if (role === "administrator") return ADMINISTRATION_NAVIGATION;
  if (isReadingRole(role)) return READING_NAVIGATION;
  return [];
}

export function getRoleRedirect(role, pathname) {
  const isAdminPath = pathname === "/admin" || pathname.startsWith("/admin/");
  if (role === "administrator") {
    return pathname === "/" || pathname === USER_MANAGEMENT_PATH ? null : "/";
  }
  if (!isValidAppRole(role)) {
    // Invalid roles must never fall back to "/", which would hand them the
    // reading home. Allow /forbidden itself so <Navigate> cannot loop.
    return pathname === FORBIDDEN_PATH ? null : FORBIDDEN_PATH;
  }
  return isAdminPath ? "/" : null;
}

/**
 * Whether vocabulary may be pushed to Eudic.
 *
 * Disabled for every role by product decision. The server answers 401 before
 * authentication and 403 for every authenticated role, so the client mirrors
 * that contract and never issues the request. Roles are never treated as
 * synonyms: administrator, user, guest and missing/unknown values all resolve
 * to the same "no privilege" result without equating any of them.
 */
export function canSyncVocabularyToEudic(_role) {
  return false;
}
