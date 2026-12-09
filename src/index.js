import React, { Profiler } from 'react';
import ReactDOM from 'react-dom/client';
import LogInAndSignup from './components/LogInAndSignUp/logInAndSignUp';
import reportWebVitals from './reportWebVitals';
import { BrowserRouter as Router, Routes, Route, Navigate, NavLink, useLocation } from "react-router-dom";
import { Provider } from 'react-redux';
import stor from './reducers/index';
import { createStore } from 'redux';
import './components/design/design.css'
import HomePage from './components/HomePage/HomeTap/HomePage';
import Messages from './components/HomePage/MessageTap/Message';
import './bootstrap/css/bootstrap.css'
import Profile from './components/HomePage/Profile/Profile';
import ReceivedMessages from './components/HomePage/MessageTap/ReceivedMessg';
import RequireAuth from './components/RequireAuth/RequireAuth';
import Sea from './components/Sea/Sea';
import BottleShare from './components/BottleShare/BottleShare';
import { PrivacyPage, TermsPage } from './components/legal/legal';
import NotFound from './components/NotFound/NotFound';
import { initBackgroundSound } from './backgroundVideo';
import { initSeaLayer, removeSeaLayer, restoreSeaLayer, SEALESS_ROUTES } from './seaLayer';
import { isLoggedIn, startIdleLogout } from './api';
import api from './api';
/* Imported last on purpose: several component stylesheets set their own size
   for the same class names, and this file's accessibility rules must win the
   tie. Moving it up the list silently disables half of them. */
import './components/design/a11y.css'


/* Background <video>: start playing on load (muted, so a refresh can never
   leave it frozen) and then turn the sound on as soon as the browser allows —
   see src/backgroundVideo.js. */
initBackgroundSound();

/* The sea and sky by time of day. Mounted once at boot: it inserts its own
   layer behind the content and never touches a component's DOM. Pages that
   must NOT carry it (the sea map's tiles, the legal pages) unmount it with
   removeSeaLayer() and re-arm it on the way out — see SeaLayerGate. */
initSeaLayer();

/* App-wide inactivity guard.
 *
 * The timer used to live inside RequireAuth, so it only counted while a
 * protected page (Home, Profile…) was mounted. The pages a visitor actually
 * sits on — the login page and the message form at "/" — are public, so the
 * clock never ran and a session could stay open for hours. This mounts once at
 * the app root and watches activity on every page while a session exists. */

/* Pages that must NOT carry the sea layer.
 *
 * The map page paints bottles onto its own tiles — a tinted, blurred layer
 * behind them would wash out the very thing the page exists to show. The two
 * legal pages are deliberately plain and dark for reading, and the sea behind
 * them would be a distraction. Everything else gets the layer.
 *
 * SEALESS_ROUTES is imported from seaLayer.js (see the top of this file) and
 * is needed in TWO places: the gate below mounts/unmounts on a route change,
 * and the layer's own minute timer asks the same question before every repaint
 * (isSealessPage in seaLayer.js). Without that second check the timer put the
 * sun and moon back on /Sea one minute after the gate removed them. */

function SeaLayerGate() {
  const { pathname } = useLocation();

  React.useEffect(() => {
    if (SEALESS_ROUTES.indexOf(pathname) >= 0) removeSeaLayer();
    else restoreSeaLayer();
  }, [pathname]);

  return null;
}

function SessionGuard() {
  const location = useLocation();
  React.useEffect(() => {
    // Re-run on every route change. The guard used to run once on mount, when
    // the visitor is nearly always still signed out (the login page is where
    // the app starts), so it returned early and never armed — leaving the
    // session open for hours. Keying on the path re-checks right after login
    // navigates to /Home, when the token now exists.
    if (!isLoggedIn()) return undefined;

    const stop = startIdleLogout({
      minutes: 15,
      onLogout: () => { /* clearSession + redirect happen inside */ },
    });
    return stop;
  }, [location.pathname]);

  return null;
}

/* One <title> per screen.
 *
 * The document title was hard-coded to "Secret Sail" in public/index.html, so
 * every tab, bookmark and browser history entry read the same thing. Setting it
 * here (one place, keyed on the path) keeps the tab honest without touching a
 * single page component. A page that sets its own title later — BottleShare
 * does — simply wins, because it runs after this effect. */
const TITLES = {
  '/LogInAndSignUp': 'Sign in · SecretSail',
  '/Home': 'Your log · SecretSail',
  '/SendMessages': 'Your bottles · SecretSail',
  '/ReceivedMessages': 'Bottles found · SecretSail',
  '/Profile': 'Your profile · SecretSail',
  '/Sea': 'The sea · SecretSail',
  '/Privacy': 'Privacy · SecretSail',
  '/Terms': 'Terms · SecretSail',
};
const DEFAULT_TITLE = 'SecretSail — send a message to the sea';

function RouteTitle() {
  const location = useLocation();

  React.useEffect(() => {
    const path = location.pathname.replace(/\/+$/, '') || '/';
    if (path.startsWith('/b/')) {
      document.title = 'A bottle found · SecretSail';
      return;
    }
    document.title = TITLES[path] || (path === '/' ? DEFAULT_TITLE : 'Page not found · SecretSail');
  }, [location.pathname]);

  return null;
}

/**
 * The way back from Stripe.
 *
 * Stripe returns the tab to /Sea?book=paid&session_id=… . Nothing is decided
 * here: this posts the reference to the server, which asks Stripe whether that
 * session was actually paid — and for this account — before writing anything.
 * All this does is say what happened, then clean the query out of the URL so a
 * refresh cannot re-post the claim.
 */
function BookReturn() {
  const location = useLocation();
  const [note, setNote] = React.useState(null);

  React.useEffect(() => {
    const params = new URLSearchParams(location.search);
    const state = params.get('book');
    if (!state) return;

    const sid = params.get('session_id') || '';
    window.history.replaceState({}, '', location.pathname);

    if (state === 'cancelled') {
      setNote({ tone: 'plain', text: 'Payment cancelled — nothing was charged.' });
      return;
    }
    if (state !== 'paid' || !sid) return;

    let cancelled = false;
    api.bookClaim(sid)
      .then(() => {
        if (cancelled) return;
        setNote({ tone: 'good', text: 'Book unlocked — open the brass book in the header.' });
      })
      .catch((err) => {
        if (cancelled) return;
        setNote({
          tone: 'bad',
          text: (err && err.message) || 'the payment could not be confirmed yet — try again in a moment',
        });
      });
    return () => { cancelled = true; };
  }, [location.search, location.pathname]);

  React.useEffect(() => {
    if (!note) return undefined;
    const t = setTimeout(() => setNote(null), 9000);
    return () => clearTimeout(t);
  }, [note]);

  if (!note) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        left: '50%',
        bottom: 26,
        transform: 'translateX(-50%)',
        zIndex: 4000,
        maxWidth: 'min(430px, 90vw)',
        padding: '12px 20px',
        borderRadius: 999,
        background: 'rgba(9, 47, 68, .94)',
        border: '1px solid rgba(240, 215, 154, .5)',
        boxShadow: '0 18px 40px rgba(4, 24, 38, .45)',
        color: note.tone === 'bad' ? '#ffd9c9' : '#eaf7ff',
        fontFamily: '"Poppins", sans-serif',
        fontSize: 13.5,
        letterSpacing: '.01em',
        textAlign: 'center',
      }}
    >
      {note.text}
    </div>
  );
}

const root = ReactDOM.createRoot(document.getElementById('root'));
const store = createStore(stor);
root.render(
  <React.StrictMode>
    <Provider store={store}>
      
      <Router>
          <SessionGuard />
          <SeaLayerGate />
          <BookReturn />
          <RouteTitle />
          <Routes>
            <Route exact path="/" element={<Navigate replace to={'/LogInAndSignUp'} />} />
            <Route exact path='/LogInAndSignUp' element={<LogInAndSignup />} />
            {/* Everything below is behind the login. Without a token the guard
                redirects to /LogInAndSignUp instead of rendering the page. */}
            <Route path="/Home" element={<RequireAuth><HomePage /></RequireAuth>} />
            <Route path="/SendMessages" element={<RequireAuth><Messages /></RequireAuth>} />
            <Route path="/ReceivedMessages" element={<RequireAuth><ReceivedMessages /></RequireAuth>} />
            <Route path="/Profile" element={<RequireAuth><Profile /></RequireAuth>} />
            {/* The public sea: open to anyone, sign-in not required. This is
                the only page that shows other people's bottles to a visitor
                with no account — voyage data only, never the text. */}
            <Route path='/Sea' element={<Sea />} />
            {/* Public legal pages. Required before the site takes anything
                from a stranger: the visitor must be able to read what is
                stored and what they are agreeing to. */}
            {/* A shared bottle. Public and read-only: it opens with the id in
                the URL and reads only the whitelisted voyage endpoint, so a
                link can be posted anywhere without a word of the message. */}
            <Route path='/b/:id' element={<BottleShare />} />
            <Route path='/Privacy' element={<PrivacyPage />} />
            <Route path='/Terms' element={<TermsPage />} />
            {/* No route used to match a wrong URL, so <Routes> rendered
                nothing: a blank white page with no way back. */}
            <Route path='*' element={<NotFound />} />

          </Routes>
          {/* <LogInAndSignup /> */}

      </Router>
    </Provider>
  </React.StrictMode>
);

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();