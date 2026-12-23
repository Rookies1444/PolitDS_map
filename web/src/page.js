// Which page this is: the map, the admin panel (#admin) or the owner's page (#owner).

const RETURN = 'politds-return'; // where to come back after the Discord sign-in

export function pageOf({ hash = '', pathname = '', search = '' }, returnTo = '') {
  if (hash === '#owner' || /\/owner\/?$/.test(pathname)) return 'owner';
  if (hash === '#admin' || /\/admin\/?$/.test(pathname)) return 'admin';
  // back from the Discord sign-in: it drops the part after «#»
  if (new URLSearchParams(search).has('admin')) return returnTo === 'owner' ? 'owner' : 'admin';
  return 'map';
}

const read = () => { try { return sessionStorage.getItem(RETURN) ?? ''; } catch { return ''; } };
export function rememberReturn(page) { try { sessionStorage.setItem(RETURN, page); } catch { /* private mode */ } }

export const PAGE = typeof window === 'undefined' ? 'map' : pageOf(window.location, read());

/** «#admin» or «#owner» typed in the address bar of an open page: the page has to start again. */
export function reloadOnPageChange() {
  window.addEventListener('hashchange', () => { if (pageOf(window.location) !== PAGE) window.location.reload(); });
}
