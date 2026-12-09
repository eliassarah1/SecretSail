/**
 * Route guard.
 *
 * Every page behind the login used to render for anyone who typed or pasted the
 * URL — logging out cleared the token but left the address in the bar, so
 * pasting /Profile afterwards showed the account page as if you were signed in.
 * The API was still safe (it rejects every request without a token) but the UI
 * happily drew the shell, which reads as an auth bypass.
 *
 * RequireAuth checks for a real session before rendering the route. When there
 * is none it redirects to the login page and remembers where you were trying to
 * go, so signing in puts you back there instead of dumping you on the home page.
 */
import React, { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { isLoggedIn, startIdleLogout } from '../../api';

/** Minutes of no interaction before the session is dropped. */
const IDLE_MINUTES = 15;

const RequireAuth = ({ children }) => {
  const location = useLocation();

  // Auto-logout after a stretch with no activity. The timer only lives while a
  // protected page is mounted, so a signed-out visitor is never counting down.
  // Relax when the session is already gone.
  useEffect(() => {
    if (!isLoggedIn()) return undefined;
    const stop = startIdleLogout({ minutes: IDLE_MINUTES });
    return stop;
  }, [location.pathname]);

  if (!isLoggedIn()) {
    return (
      <Navigate
        replace
        to="/LogInAndSignUp"
        state={{ from: location.pathname + location.search }}
      />
    );
  }

  return children;
};

export default RequireAuth;
