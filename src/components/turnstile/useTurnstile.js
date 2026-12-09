import { useCallback, useEffect, useRef, useState } from "react";

/*
 * Cloudflare Turnstile — the signup bot check.
 *
 * WHY THIS IS A COMPONENT AND NOT A <script> TAG IN index.html
 *   The widget only makes sense when the SERVER is actually checking tokens,
 *   which it only does once TURNSTILE_SITE_KEY and TURNSTILE_SECRET are set
 *   in its environment. A script tag in index.html would load the challenge for
 *   every visitor whether or not the gate was armed — a puzzle that guards
 *   nothing. So this asks /api/health first and renders nothing unless
 *   `captcha` comes back true.
 *
 * WHY THE WIDGET IS BUILT IN A CALLBACK REF AND NOT IN AN EFFECT
 *   This is the bug that made the first version fail, and it is worth stating
 *   because it looks like a styling detail and is not: the signup form lives in
 *   a modal that is mounted and unmounted as the user toggles Log in / Sign up.
 *   An effect keyed on a config object re-runs whenever that object's identity
 *   changes, and its cleanup calls turnstile.remove(). Cloudflare had already
 *   solved the challenge and fired the callback, then the widget was torn down
 *   and re-rendered — the visible box was fine, but the React state holding the
 *   token had been cleared by the remount, so the form refused to submit a
 *   challenge that had in fact been passed.
 *
 *   A ref callback runs exactly once per real DOM node attach: attach -> render
 *   the widget, detach -> remove it. No dependency array, no remount churn, and
 *   the widget's lifetime is tied to the node's lifetime instead of to a render.
 *
 * WHY THE TOKEN IS READ FROM THE WIDGET ON SUBMIT AS WELL
 *   The callback is the primary source, but a callback that fires before React
 *   commits (or a widget that solves instantly, as Cloudflare's test keys do)
 *   can leave state momentarily behind. getResponse() asks the widget directly,
 *   so the submit path is correct even if state has not caught up yet. Both
 *   paths agree in the normal case; this only closes the race.
 *
 * USAGE
 *   const { token, widget, reset, getToken } = useTurnstile();
 *   {widget}
 *   api.register(..., getToken())
 *   reset()   // after a failed signup: tokens are single use
 */

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let scriptPromise = null;

/* Load the Turnstile script once for the whole app. A plain <script> tag cannot
 * be used because react-scripts builds a single-page app: the widget mounts
 * long after <head> is parsed. */
function loadScript() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile loaded but missing")));
    s.onerror = () => {
      scriptPromise = null; // allow a later retry instead of caching the failure
      reject(new Error("could not load the verification script"));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export default function useTurnstile() {
  const [siteKey, setSiteKey] = useState(""); // "" = gate not armed
  const [ready, setReady] = useState(false); // server config known
  const [token, setToken] = useState("");
  const [failed, setFailed] = useState("");
  const widgetId = useRef(null);

  // Ask the server whether the gate is armed. Same origin — no key needed.
  useEffect(() => {
    let alive = true;
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive) return;
        setSiteKey(d && d.captcha && d.captchaSiteKey ? String(d.captchaSiteKey) : "");
        setReady(true);
      })
      .catch(() => {
        // Server unreachable: render nothing. The signup itself will fail with
        // a clear error, which is a better message than a broken widget.
        if (alive) {
          setSiteKey("");
          setReady(true);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  /* Called by React with the container node on attach and null on detach.
   * Stable identity (useCallback with no deps that change per render beyond the
   * key) so React does not call it again on every render. */
  const mount = useCallback(
    (node) => {
      if (!node) {
        // Detach: drop the widget so the next attach starts clean. Guarded
        // because turnstile.remove() throws if the id is unknown.
        if (widgetId.current !== null && window.turnstile) {
          try {
            window.turnstile.remove(widgetId.current);
          } catch {
            /* already gone */
          }
        }
        widgetId.current = null;
        return;
      }
      if (!siteKey || widgetId.current !== null) return;

      loadScript()
        .then((ts) => {
          // The node may have been detached while the script was loading; if so
          // rendering into it would throw, so bail out.
          if (!node.isConnected || widgetId.current !== null) return;
          widgetId.current = ts.render(node, {
            sitekey: siteKey,
            theme: "light",
            size: "normal",
            callback: (t) => {
              setToken(t);
              setFailed("");
            },
            // An expired token is no longer accepted by the server. Clear it so
            // the form cannot submit a token that is guaranteed to be rejected.
            "expired-callback": () => setToken(""),
            "error-callback": () => {
              setToken("");
              setFailed("verification could not run — check your connection and reload");
            },
          });
        })
        .catch(() => setFailed("verification could not load — reload the page to try again"));
    },
    [siteKey]
  );

  /* The authoritative token: whatever the widget currently holds. Falls back to
   * state so a submit that lands between the callback and the re-render still
   * sends the real value rather than "". */
  const getToken = useCallback(() => {
    if (widgetId.current !== null && window.turnstile) {
      try {
        const live = window.turnstile.getResponse(widgetId.current);
        if (live) return live;
      } catch {
        /* widget gone — fall through to state */
      }
    }
    return token;
  }, [token]);

  const reset = useCallback(() => {
    setToken("");
    if (widgetId.current !== null && window.turnstile) {
      try {
        window.turnstile.reset(widgetId.current);
      } catch {
        /* widget gone; the token is already cleared */
      }
    }
  }, []);

  const enabled = !!siteKey;

  const widget = enabled ? (
    <div className="turnstile-box">
      <div ref={mount} />
      {failed ? <div className="turnstile-failed">{failed}</div> : null}
    </div>
  ) : null;

  return { enabled, ready, token, widget, reset, getToken };
}
