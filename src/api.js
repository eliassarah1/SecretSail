/**
 * SecretSail API client.
 *
 * In development the CRA dev server proxies /api to http://localhost:4000
 * (see "proxy" in package.json), so relative URLs just work. For a build that
 * is served from somewhere else, set REACT_APP_API_BASE to the API origin.
 */
const BASE = process.env.REACT_APP_API_BASE || '';

const USER_KEY = 'secretsail.user';
/* Pre-launch gate F2: the session token is NO LONGER stored in localStorage.
 * The server sets it as an HttpOnly, SameSite=Lax cookie (`ss_session`), and
 * this client sends it automatically with `credentials: 'include'`. Keeping a
 * readable copy in localStorage defeated that flag: any XSS anywhere on the
 * origin could read it and keep the credential forever. Only the cached user
 * object lives in storage now — it is a display hint, not a credential. */
const LEGACY_TOKEN_KEY = 'secretsail.token';

/** Older builds stored the token here. Sweep it on first load so an existing
 *  browser does not leave a readable credential behind after this change. */
try {
  localStorage.removeItem(LEGACY_TOKEN_KEY);
} catch {
  /* private mode */
}

/**
 * There is no token to read any more — the cookie is HttpOnly by design.
 *
 * Kept as an exported function because call sites and tests reference it; it
 * now reports whether a session is *believed* to exist, based on the cached
 * user object. Only the server can truly answer this, which is what
 * authState() does with a real request.
 */
export const getToken = () => '';

export const getUser = () => {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
};

/**
 * Is the stored token still usable?
 *
 * The server signs a 30-day JWT, so simply having a token in localStorage used
 * to read as "signed in" even weeks later. We now read the token's own `exp`
 * claim: if it is missing or in the past the session is treated as gone and
 * cleared, so a stale tab can never present itself as logged in.
 */
/**
 * Is there still a usable session?
 *
 * The token is HttpOnly now, so this file cannot read its `exp` claim. The
 * answer therefore comes from the cached user object plus the `ended` flag:
 *  - no cached user  -> not signed in
 *  - ended flag set  -> the server refused us
 * A stale cookie is caught by the server on the next authenticated request and
 * surfaces as a real 401, which is what marks the session ended. Nothing is
 * deleted from storage here except the user cache.
 */
export const isLoggedIn = () => {
  if (ended) return false;
  return !!getUser();
};

/**
 * Read the `exp` claim from a JWT as milliseconds since epoch, or 0 if it
 * cannot be read.
 *
 * The unit is ambiguous in the wild and that ambiguity caused a real bug: this
 * server puts MILLISECONDS in `exp` (see signToken: Date.now() + days*864e5),
 * but this reader multiplied by 1000 as though `exp` were in SECONDS. A token
 * that should die in 30 days instead read as expiring in ~57,000 years, so the
 * expiry check never fired and sessions never ended.
 *
 * Rather than assume one unit, infer it from magnitude. A seconds-since-epoch
 * value for any plausible date (1970..9999) is < 1e11; a milliseconds value for
 * any date after 1973 is >= 1e11. Normalise on that, so the reader is correct
 * whether `exp` arrives in seconds or milliseconds.
 */
function tokenExpiry(token) {
  try {
    const payload = token.split('.')[1];
    if (!payload) return 0;
    const json = JSON.parse(
      atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
    );
    const raw = Number(json.exp);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    // < 1e11  -> seconds (multiply to ms);  >= 1e11 -> already milliseconds.
    const ms = raw < 1e11 ? raw * 1000 : raw;
    return ms;
  } catch {
    return 0;
  }
}

/** Persist the session returned by any auth endpoint. */
export function saveSession(session) {
  try {
    /* F2: only the user object is persisted. The token is never written here —
     * the server already sent it as an HttpOnly cookie, and a second readable
     * copy in localStorage is exactly what this fix removes. */
    if (session && session.user) {
      localStorage.setItem(USER_KEY, JSON.stringify(session.user));
    }
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  } catch (e) {
    console.warn('could not persist session', e);
  }
  // A successful sign-in is the cure for an ended session, so the state that
  // drives the "your session ended" banner is cleared here — every sign-in path
  // (login, Google, register, password reset) funnels through this function, so
  // the banner can never outlive the problem it describes.
  clearSessionEnded();
  return session.user;
}

/**
 * Update the stored user record WITHOUT touching the token.
 *
 * Used after a profile save. The token stays valid (the server signs it from
 * the user id, not from profile fields), but the cached user object is what the
 * header and the idle timer read on a fresh load. Without this, a saved avatar
 * lived only in React state: the header looked right until the page was
 * reloaded, then reverted to the old mark from localStorage.
 */
export function saveStoredUser(patch) {
  try {
    const current = JSON.parse(localStorage.getItem(USER_KEY) || 'null') || {};
    const next = { ...current, ...(patch || {}) };
    localStorage.setItem(USER_KEY, JSON.stringify(next));
    return next;
  } catch (e) {
    console.warn('could not persist user', e);
    return null;
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(LEGACY_TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch (e) {
    /* ignore */
  }
}

/**
 * Send the browser to the login page after the session has died.
 *
 * This lives outside React on purpose: it is called from the fetch wrapper,
 * where there is no router or component to call navigate() on. A hard
 * redirect is fine here and avoids the page sitting on a dead session while a
 * soft redirect is queued. Public paths are left alone so an anonymous visitor
 * who hits a 401 (for example the outside-bottle page) is not yanked away.
 */
export function redirectToLogin() {
  try {
    const here = window.location.pathname;
    if (here === '/LogInAndSignUp' || here === '/Google' || here === '/Sea' || here === '/') return;
    window.location.replace('/LogInAndSignUp');
  } catch (e) {
    /* ignore */
  }
}

/**
 * Where to go after a successful sign-in.
 *
 * The route guard leaves the page it bounced (`state.from`) in the history
 * entry. Reading it back means a visitor sent to the login page from /Profile
 * returns to /Profile once they sign in, rather than being dropped on Home and
 * having to navigate again. Only same-origin paths are honoured.
 */
export function afterLoginPath(fallback = '/Home') {
  try {
    const from = (window.history.state && window.history.state.usr &&
      window.history.state.usr.from) || '';
    if (typeof from === 'string' && from.startsWith('/') && !from.startsWith('//')) {
      return from;
    }
  } catch (e) {
    /* ignore */
  }
  return fallback;
}

/**
 * Inactivity auto-logout.
 *
 * The JWT is valid for 30 days, so a session left open (a shared or borrowed
 * machine, a tab forgotten in the background) stayed signed in indefinitely.
 * This watches real user activity and, after `minutes` of no interaction,
 * clears the session and sends the browser to the login page.
 *
 * Returns a cleanup function that removes every listener and clears the timer —
 * call it on unmount so a guard that unmounts (e.g. after logout) does not keep
 * a stray timer alive.
 *
 * Activity is anything that means "a human is here": pointer moves and clicks,
 * key presses, scrolling, and touch. The timer is throttled so a fast mouse
 * does not hammer it — one reset per few seconds is plenty.
 */
export function startIdleLogout({ minutes = 15, onLogout } = {}) {
  const limitMs = Math.max(1, minutes) * 60 * 1000;
  const THROTTLE_MS = 5000; // ignore activity bursts; one reset per 5s
  let timer = null;
  let lastReset = 0;
  // The wall-clock moment the session must die. A bare setTimeout is not enough:
  // a hidden/backgrounded tab has its timers frozen or throttled by the browser,
  // so a 15-minute timer can sit unfired for hours and the user returns to a
  // still-signed-in page (measured: 45 min away, still logged in). We therefore
  // record the deadline and ALSO compare against it on every wake-up.
  let deadline = 0;

  const fire = () => {
    clearSession();
    try {
      if (typeof onLogout === 'function') onLogout();
    } catch (e) {
      /* ignore */
    }
    redirectToLogin();
  };

  const arm = () => {
    if (timer) clearTimeout(timer);
    deadline = Date.now() + limitMs;
    timer = setTimeout(fire, limitMs);
  };

  // True when the wall clock has already passed the deadline — used on a wake-up
  // so an expired session dies immediately instead of being quietly renewed.
  const expired = () => deadline > 0 && Date.now() >= deadline;

  // A slow backup poll. A single setTimeout is not trustworthy: a backgrounded
  // or throttled tab can have its timers frozen for hours, so the one 15-minute
  // timer may never fire and the user returns to a live session. This interval
  // re-checks the deadline four times a minute. Even if the browser throttles
  // the interval too, it resumes the moment the tab is foregrounded — and the
  // deadline is wall-clock, so the session still dies on time.
  let poll = null;

  const check = () => {
    if (expired()) fire();
  };

  const onActivity = () => {
    if (expired()) { fire(); return; }   // idle too long while the tab slept
    const now = Date.now();
    if (now - lastReset < THROTTLE_MS) return;
    lastReset = now;
    arm();
  };

  const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'wheel', 'click'];
  events.forEach((ev) =>
    window.addEventListener(ev, onActivity, { passive: true, capture: true })
  );

  // A tab left in the background still ages out: when it is brought back to the
  // foreground we re-check the deadline (the throttled timer may never have run)
  // and log out if the idle limit has already passed.
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    if (expired()) { fire(); return; }
    onActivity();
  };
  document.addEventListener('visibilitychange', onVisible);
  // Some browsers fire `focus`/`pageshow` on a tab that was merely backgrounded
  // (or restored from bfcache) without a visibilitychange — cover those too.
  window.addEventListener('focus', onVisible);
  window.addEventListener('pageshow', onVisible);

  arm(); // start counting immediately
  poll = setInterval(check, 15000); // and keep re-checking while the tab lives

  return function stopIdleLogout() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (poll) clearInterval(poll);
    poll = null;
    deadline = 0;
    events.forEach((ev) => window.removeEventListener(ev, onActivity, { capture: true }));
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onVisible);
    window.removeEventListener('pageshow', onVisible);
  };
}

/**
 * Shared, observable auth state — ONE source of truth for "who am I right now".
 *
 * Why this exists (2026-10-29): the header (which reads cached localStorage) and
 * the Sea page (which validated the token) made two INDEPENDENT decisions about
 * whether the visitor was signed in. When the server retired a token — a second
 * sign-in bumps `tv` and kills every older token — the header still said "signed
 * in" while the Sea fell back to anonymous mode: no list, no trail, no tally. To
 * a signed-in visitor the page simply looked broken.
 *
 * The cure is not to patch each page separately; it is to answer the question in
 * exactly one place and let every component subscribe. `authState()` returns
 * { status, reason } where status is one of:
 *
 *   'in'      a stored session that we have not been told is dead
 *   'out'     no stored session (never signed in, or signed out deliberately)
 *   'ended'   a session EXISTED and the SERVER rejected it: expired, retired by
 *             another sign-in, password changed, or logged out elsewhere
 *
 * 'ended' is the state that used to be invisible. Pages must render it as a
 * visible "your session ended — sign in again" rather than pretending the
 * visitor is an anonymous stranger, which is what misled a real user.
 */
const listeners = new Set();
let ended = false;         // a session existed and the server rejected it
let endReason = '';        // why, for the banner ('expired', 'signed-in-elsewhere', ...)

export function onAuthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* a broken subscriber must never stop the others */
    }
  });
}

/**
 * Record that the server rejected our session. Called ONLY from a real 401 on an
 * authenticated request — never from a guess — so the banner cannot cry wolf.
 * `reason` is advisory text for the UI.
 */
export function markSessionEnded(reason = 'expired') {
  ended = true;
  endReason = reason;
  try {
    localStorage.removeItem(LEGACY_TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    /* private mode */
  }
  emit();
}

/** Clear the "ended" flag — after a successful sign-in, or when dismissed. */
export function clearSessionEnded() {
  if (!ended) return;
  ended = false;
  endReason = '';
  emit();
}

/* ------------------------------------------------------------------ deleted
 * TASK 5E-4 (G-1). Deleting an account is irreversible and the tab is sent to
 * the landing page afterwards. Without a one-shot marker the member arrives at
 * a normal-looking home page with no confirmation that anything happened, which
 * for a destructive action reads as "did that work, or did I break something?".
 *
 * The marker is written JUST BEFORE the redirect (a full page load, so in-memory
 * state would not survive) and read once by the landing page, which shows the
 * notice and clears it. sessionStorage is right here rather than localStorage:
 * it is per-tab and disappears when the tab closes, so the notice cannot follow
 * the member around later.
 *
 * A plain string constant, not a secret: it lives in the client bundle and
 * carries no more weight than "the user clicked a button".
 */
const DELETED_KEY = 'secretsail.accountDeleted';

/** Mark that the account was just deleted, so the landing page can say so. */
export function markAccountDeleted() {
  try {
    sessionStorage.setItem(DELETED_KEY, '1');
  } catch {
    /* private mode — the redirect still works, only the notice is lost */
  }
}

/** Read and clear the one-shot marker. Returns true at most once. */
export function consumeAccountDeleted() {
  try {
    const hit = sessionStorage.getItem(DELETED_KEY) === '1';
    if (hit) sessionStorage.removeItem(DELETED_KEY);
    return hit;
  } catch {
    return false;
  }
}

/**
 * The single answer to "is this visitor signed in?".
 *
 * Deliberately does NOT call isLoggedIn(): that function DELETES the stored
 * token when it dislikes the exp claim, which would destroy the evidence this
 * function needs to tell 'ended' from 'out'. It reads the raw storage instead
 * and reports what it finds.
 */
export function authState() {
  let user = null;
  try {
    user = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    /* private mode: no storage, treat as signed out */
  }
  if (ended) return { status: 'ended', reason: endReason, user: null };
  /* F2: the session token is HttpOnly and unreadable here, so its `exp` cannot
   * be inspected. Presence of the cached user is the only local signal; a
   * genuinely dead cookie is caught by the server and reported as 'ended'. */
  if (user) return { status: 'in', reason: '', user };
  return { status: 'out', reason: '', user: null };
}

async function request(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };

  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers,
      /* F2: the session lives in an HttpOnly cookie, so it is only sent when the
       * request asks for credentials. Without this every authenticated call
       * would arrive anonymous. `auth` is kept as a parameter for call sites
       * that must not carry the session (none currently, but the signature is
       * part of the module's contract). */
      credentials: auth ? 'include' : 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new Error('cannot reach the server - is it running? (node server/server.js)');
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    if (res.status === 401) {
      /* The session is gone (expired, revoked, or logged out in another tab).
       *
       * This used to clear storage and bounce the browser to the login page,
       * which on a PUBLIC page like /Sea looked like the visitor had been
       * silently downgraded to a stranger: the list and trail vanished and
       * nothing said why. It now records that a session ENDED, so every page
       * can show a clear "sign in again" instead of pretending nobody is here.
       *
       * The redirect is kept only for pages that genuinely cannot render
       * without a session — a public page must never be hijacked away. */
      /* F2: the token is HttpOnly, so `hadSession` can no longer be read from
       * storage. The cached user object is the equivalent signal — if we
       * believed someone was signed in and the server just said 401, a session
       * genuinely ended and the banner is warranted. */
      const hadSession = !!(auth && getUser());
      clearSession();
      if (hadSession) markSessionEnded('expired');
      redirectToLogin();
    }
    if (res.status === 429) {
      // The server is throttling us. Surface its own retry hint rather than a
      // bare "request failed", so the UI can say "wait" instead of looking broken.
      const retry = res.headers.get('Retry-After');
      const secs = retry ? Number(retry) : 0;
      const wait = secs > 0 ? ` — try again in about ${Math.ceil(secs / 60)} min` : '';
      throw new Error(((data && data.error) || 'too many requests') + wait);
    }
    const err = new Error((data && data.error) || `request failed (${res.status})`);
    // Callers sometimes need to tell "this is gone" (404) from "this broke".
    // Sea tab uses it to drop a pin for a bottle that left the water.
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * Map an API message onto the shape the UI components already expect.
 * `country` is what the inbox label prints, so the sender's CITY goes there
 * when we have one — a bottle is meant to say where it drifted in from, not
 * which person threw it.
 */
export const toUiMessage = (m) => ({
  id: m.id,
  messageText: m.text,
  type: m.type,
  date: m.createdAt ? new Date(m.createdAt).toLocaleDateString() : '',
  createdAt: m.createdAt || '',
  country: m.authorCity || m.authorCountry || m.country || 'somewhere',
  city: m.authorCity || '',
  read: !!m.read,
  openMessage: false,
  // Drift simulation for the sender's own bottles (null for received ones).
  driftStatus: m.driftStatus || null,
  outcomeLabel: (m.driftStatus && m.driftStatus.outcomeLabel) || null,
  washedAt: m.washedAt || null,
  deliveredAt: m.deliveredAt || null,
  // `mine` marks a bottle the signed-in user sent. The sender's own view must
  // never name the destination until it has been read, so the UI uses this to
  // show "where it is going" only once driftStatus.toCountry exists.
  mine: !!m.mine,
});

/** Human wording for each stage of a bottle's journey. */
export const STAGE_LABELS = {
  thrown: 'Thrown into the sea',
  drifting: 'At sea',
  washed_ashore: 'Ashore',
  in_the_surf: 'Ashore, unread',
  unclaimed: 'Unclaimed',
  picked_up: 'Found',
  sank: 'The sea kept it',
  unknown: 'Unknown',
};

export const stageLabel = (s) => STAGE_LABELS[s] || 'Unknown';

/** "3 d 4 h" / "5 h 20 m" — compact, for a duration in milliseconds. */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0 m';
  const m = Math.floor(ms / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${mm} m`;
  return `${mm} m`;
}

/**
 * Where is this visitor?
 *
 * Returns {} — always. Location is resolved SERVER-SIDE from the socket IP
 * (server.js lookupIp), on every path that stores a city: register, Google
 * sign-up, signed-in bottle send and anonymous bottle send. The browser used
 * to call https://ipapi.co/json/ here, but that request was blocked by our own
 * connect-src CSP, so it produced a console error for every visitor and
 * returned nothing usable anyway (Task 6B finding 5). Worse, the city it sent
 * was trusted by the server ahead of the IP lookup, meaning a client could
 * choose the stored origin of a bottle by editing the request body.
 *
 * The function is kept rather than deleted because four call sites use it and
 * a server-only location is now the single source of truth. Never throws.
 */
export async function detectLocation() {
  return {};
}

export const api = {
  register: (userName, email, password, place, turnstileToken) =>
    request('/api/auth/register', {
      method: 'POST',
      body: {
        userName,
        email,
        password,
        city: (place && place.city) || '',
        country: (place && place.country) || '',
        // Only present when the signup form solved a challenge. The server
        // ignores it entirely when no Turnstile keys are configured, so an
        // empty value here is harmless.
        turnstileToken: turnstileToken || '',
      },
      auth: false,
    }),
  login: (userName, password) =>
    request('/api/auth/login', { method: 'POST', body: { userName, password }, auth: false }),
  forgotPassword: (ident) =>
    request('/api/auth/forgot', { method: 'POST', body: { email: ident }, auth: false }),
  resetPassword: (ident, code, password) =>
    request('/api/auth/reset', {
      method: 'POST',
      body: { email: ident, code, password },
      auth: false,
    }),
  loginWithGoogle: (credential, place) =>
    request('/api/auth/google', {
      method: 'POST',
      body: { credential, city: (place && place.city) || '', country: (place && place.country) || '' },
      auth: false,
    }),
  /**
   * End the session on the SERVER as well as in this tab.
   *
   * Pre-launch gate F2 added this because the session moved into an HttpOnly
   * cookie: clearing localStorage alone no longer logs anyone out, since the
   * cookie stays valid until it expires. The endpoint bumps the account's token
   * version (invalidating every token issued so far) and clears the cookie.
   * Local state is cleared regardless of the network result, so a failed call
   * never leaves the user trapped in a signed-in shell.
   */
  logout: async () => {
    try {
      await request('/api/auth/logout', { method: 'POST', auth: false });
    } catch {
      /* offline or server down: still sign out locally below */
    } finally {
      clearSession();
      /* Deliberate logout is NOT an "ended" session — clearing the flag keeps
       * the "your session ended" banner off the page we are bouncing to. */
      clearSessionEnded();
    }
    return { ok: true };
  },
  me: () => request('/api/me'),
  /**
   * DELETE /api/me — erase the account (Gate 4, F-G4-3).
   *
   * The server requires proof of ownership: the current password, or for a
   * Google-only account a fresh Google credential. On success the session
   * cookie is cleared server-side and every token is dead, so local state is
   * cleared here as well and the browser is left signed out.
   *
   * TASK 5E-4 (G-3): the clear used to sit in a `finally`, so a REJECTED delete
   * — a mistyped password, a Google account that does not own the row — wiped
   * the cached user while the session cookie was still perfectly valid. The
   * member was left half signed out: still authenticated on the server, but the
   * tab believed otherwise and the next navigation bounced to the login page.
   * The spec for this control is explicit that a failed attempt must leave the
   * member signed in, so the clear now runs only on the success path.
   */
  deleteAccount: async ({ password, googleCredential } = {}) => {
    const res = await request('/api/me', {
      method: 'DELETE',
      body: { password: password || '', googleCredential: googleCredential || '' },
    });
    // Success only: the account is gone server-side, so drop the local copy.
    clearSession();
    clearSessionEnded();
    return res;
  },
  /**
   * PATCH /api/me. A password change bumps the account's token version, which
   * invalidates every token issued before it — including the one in this tab.
   * The server sends a fresh token back in that case, so it has to be stored
   * here or the user is thrown out the moment they change their own password.
   */
  updateMe: async (patch) => {
    const res = await request('/api/me', { method: 'PATCH', body: patch });
    /* F2: a password change makes the server mint a new token and set it as a
     * fresh HttpOnly cookie. Nothing is written to localStorage here — the
     * browser already holds the new cookie. Only the cached user is refreshed. */
    if (res && res.token) {
      const { token, ...user } = res;
      void token;
      if (Object.keys(user).length) saveSession({ user });
    }
    return res;
  },
  testEmail: () => request('/api/me/test-email', { method: 'POST' }),
  messages: (box, type) =>
    request('/api/messages?box=' + box + (type ? '&type=' + encodeURIComponent(type) : '')),
  /** Signed-in send: drops a bottle into the open pool, no recipient chosen.
   *  `place` is where the sender is right now (from the IP) — it decides both
   *  the route's starting point and which country the bottle is aimed at. */
  send: (type, text, place) =>
    request('/api/messages', {
      method: 'POST',
      body: {
        type,
        text,
        city: (place && place.city) || '',
        country: (place && place.country) || '',
      },
    }),
  /** No account needed — goes to the outside reserve table instead. */
  sendOutside: (type, text, place) =>
    request('/api/bottle', {
      method: 'POST',
      body: { type, text, city: (place && place.city) || '', country: (place && place.country) || '' },
      auth: false,
    }),
  markRead: (id) => request('/api/messages/' + id, { method: 'PATCH', body: { read: true } }),
  remove: (id) => request('/api/messages/' + id, { method: 'DELETE' }),
  /** The public sea: every bottle still out there. No account needed.
   * `status` (optional) asks the server for the newest of ONE bucket — see the
   * Sea list, which otherwise cannot show unclaimed bottles at all because they
   * are the oldest and never survive the whole-sea cap. */
  publicMap: (bbox, status) => {
    const q = [];
    if (bbox) q.push(`bbox=${encodeURIComponent(bbox)}`);
    if (status) q.push(`status=${encodeURIComponent(status)}`);
    return request(`/api/public/map${q.length ? `?${q.join('&')}` : ''}`, { auth: false });
  },
  /** One bottle's voyage, for a shared link. Voyage data only. */
  publicBottle: (id) => request('/api/public/bottle/' + id, { auth: false }),

  /** The bottle of the day: one anonymous bottle the server picks for everyone.
   *  Same public whitelist as the map — voyage data only, never the text. */
  publicFeatured: () => request('/api/public/featured', { auth: false }),

  /** Only the bottles the signed-in visitor threw.
   *
   * The public sea is anonymous on purpose, so this is the one personal view:
   * the server filters its own sea snapshot down to the caller's bottles and
   * returns nothing to anyone else. Signed out, it resolves to an empty list
   * rather than an error — the page simply has no card to show.
   *
   * `status` (optional) narrows to one bucket, same words as the tally cards. */
  seaMine: (status) => {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return request(`/api/sea/mine${q}`).catch(() => ({
      bottles: [], total: 0, shown: 0, capped: false,
      stats: { drifting: 0, washed_ashore: 0, waiting_shore: 0 },
    }));
  },

  /**
   * The path a bottle has travelled so far (public, no account needed).
   * Fetched on demand — only when a visitor clicks a bottle — so the map's own
   * poll stays small. Returns { points: [{lat,lon}], kmDone }.
   */
  publicTrail: (id) => request('/api/public/bottle/' + id + '/trail', { auth: false }),
  /** What is waiting on the signed-in user's own shore. Metadata only. */
  shore: () => request('/api/shore'),
  /** Sea-wide totals. The server requires a signed-in caller here (it reports
   *  active-user counts), so this must send the token — `auth: false` made it
   *  post without one, earn a 401, and trip the global "session is dead" handler
   *  that clears storage and bounces to the login page. */
  stats: () => request('/api/stats'),
  health: () => request('/api/health', { auth: false }),

  /**
   * The keepsake book's price and lock state.
   *
   * Public on purpose: the number has to be readable before anyone signs in.
   * The token still rides along when there is one — without it the server
   * cannot say whether THIS sailor already owns the book, and the panel would
   * offer a price to someone who has already paid. A missing token is not an
   * error here, so the endpoint answers `unlocked: false` rather than 401. */
  book: () => request('/api/book'),
  /** Open a Stripe Checkout page for the signed-in account. `plan` is 'once'
   *  (a single payment) or 'monthly' (a subscription). */
  bookCheckout: (plan, method) => request('/api/book/checkout', {
    method: 'POST',
    body: method ? { plan: plan || 'once', method } : { plan: plan || 'once' },
  }),
  /** Come back from Stripe: the server verifies the session with Stripe itself. */
  bookClaim: (sessionId) => request('/api/book/claim', { method: 'POST', body: { sessionId } }),
  /**
   * The paid book, pressed by the SERVER and returned as a Blob.
   *
   * It used to be rendered in the browser, which meant the price could be
   * skipped by calling the renderer from the console. Now the file only exists
   * for an account the server has marked as paid — 402 means it was not bought.
   */
  /* The FREE preview, pressed by the server: the same two sheets and price page
   * the browser used to compose. Keeping it on the server is what allows the
   * book renderer to stay out of the shipped bundle (2026-10-28 audit, run-2). */
  bookPreview: async (ids) => {
    let res;
    try {
      res = await fetch(BASE + '/api/book/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ids: ids || [] }),
      });
    } catch {
      throw new Error('cannot reach the server - is it running?');
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let message = 'could not build the preview';
      try {
        const parsed = JSON.parse(text);
        if (parsed && parsed.error) message = parsed.error;
      } catch { /* not JSON */ }
      throw new Error(message);
    }
    return res.blob();
  },

  bookDownload: async (ids) => {
    let res;
    try {
      res = await fetch(BASE + '/api/book/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ids: ids || [] }),
      });
    } catch {
      throw new Error('cannot reach the server - is it running?');
    }
    if (!res.ok) {
      let msg = 'the book could not be pressed';
      try {
        const d = await res.json();
        if (d && d.error) msg = d.error;
      } catch { /* not JSON */ }
      if (res.status === 401) {
        clearSession();
        redirectToLogin();
      }
      throw new Error(msg);
    }
    return res.blob();
  },
};

export default api;
