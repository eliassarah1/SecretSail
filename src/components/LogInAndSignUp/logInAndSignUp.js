import React, { useEffect, useRef, useState } from "react";
import { useSelector } from "react-redux";
import { Navigate, NavLink, useNavigate, useSearchParams } from 'react-router-dom';
import { useBetween } from "use-between";
import SendMessage from "../sendMessageText/sendMessage";
import IntroBar from "../introBar/IntroBar";
import './logInAndSignUp.css';
import { ControlBar, Player } from 'video-react';
import Modal from 'react-bootstrap/Modal';
import Button from 'react-bootstrap/Button';
import { clipSource, CLIP_POSTER, clipAutoplay, clipPreload } from '../../backgroundClip'
import Logo from '../../photo/logo.jpg'

import api, { saveSession, saveStoredUser, isLoggedIn, clearSession, detectLocation, afterLoginPath, consumeAccountDeleted } from "../../api";
import useTurnstile from "../turnstile/useTurnstile";
import { checkPasswordStrength, passwordScore, PASSWORD_MIN, PASSWORD_PASSPHRASE_MIN, COMMON_PASSWORDS } from "../../validatePassword";
import SupportButton from "../supportButton/supportButton";
import MusicButton from "../musicButton/musicButton";



const LogInAndSignup = (props) => {


    const state = useSelector((state) => state.data);
    const { setUserInfo, sethidHomeIntro } = useBetween(state.useShareState);

    const [login, setlogin] = useState(true);
    const [Conflogin, setConflogin] = useState(true);

    /* TASK 5E-4 (G-1). Read the one-shot "account was deleted" marker left by
     * the profile page before its redirect. consumeAccountDeleted() clears it
     * as it reads, so a refresh does not show the notice a second time.
     * Initialised lazily inside useState so it runs exactly once per mount. */
    const [accountDeleted, setAccountDeleted] = useState(() => consumeAccountDeleted());

    const [LoginInputText, setLoginInputText] = useState({
        UserName: "",
        Password: "",

    });

    const [SignUpInputText, setSignUpInputText] = useState({
        UserName: "",
        Email: "",
        Password: "",
        ConfirmPassword: ""
    });

    const [Error, setError] = useState({
        error: "*Please enter all fields correctly", anyError: false,

    });

    // Bot check. `enabled` is false until (and unless) the server reports that
    // Turnstile keys are configured, in which case `widget` is the challenge
    // and `token` is what the signup request carries.
    const captcha = useTurnstile();
    const [svcMsg, setSvcMsg] = useState("");

    /* Per-field checks. Nothing is printed under a field until the person
       starts typing in it, and each row uses exactly the rules the server
       enforces on register: USERNAME_OK in server.js, and the same
       checkPasswordStrength() the form already calls. */
    const nameValue = SignUpInputText.UserName || "";
    const passValue = SignUpInputText.Password || "";
    const emailValue = SignUpInputText.Email || "";
    const nameTouched = nameValue.length > 0;
    const passTouched = passValue.length > 0;

    const nameRules = [
        { label: "2\u201332 characters", ok: nameValue.trim().length >= 2 && nameValue.trim().length <= 32 },
        { label: "letters, numbers, spaces, . _ - only", ok: /^[\p{L}\p{N} ._-]{2,32}$/u.test(nameValue.trim()) },
    ];

    const pwClasses =
        (/[a-z]/.test(passValue) ? 1 : 0) + (/[A-Z]/.test(passValue) ? 1 : 0) +
        (/[0-9]/.test(passValue) ? 1 : 0) + (/[^A-Za-z0-9]/.test(passValue) ? 1 : 0);
    const squash = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
    const emailLocal = emailValue.includes("@") ? emailValue.split("@")[0] : emailValue;
    const sameAsIdentity =
        (squash(nameValue).length >= 3 && squash(passValue).startsWith(squash(nameValue))) ||
        (squash(emailLocal).length >= 3 && squash(passValue).startsWith(squash(emailLocal)));

    const passRules = [
        { label: "at least " + PASSWORD_MIN + " characters", ok: passValue.length >= PASSWORD_MIN },
        { label: "not a common password", ok: passValue.length > 0 && !COMMON_PASSWORDS.has(passValue.toLowerCase()) },
        { label: "letters with numbers or symbols (or " + PASSWORD_PASSPHRASE_MIN + "+ characters)", ok: passValue.length >= PASSWORD_PASSPHRASE_MIN || (passValue.length > 0 && pwClasses >= 2) },
        { label: "not your username or email", ok: passValue.length > 0 && !sameAsIdentity },
    ];

    const renderChecks = (rows) => (
        <ul className="liveChecks" aria-live="polite">
            {rows.map((r) => (
                <li key={r.label} className={r.ok ? "checkOk" : "checkPending"}>
                    <span aria-hidden="true">{r.ok ? "\u2713" : "\u2022"}</span> {r.label}
                </li>
            ))}
        </ul>
    );



    // Location captured at signup. City is what the delivery logic wants, so it
    // is held here and handed to register()/the Google flow; the country rides
    // along only so the inbox can fall back to it.
    const [place, setPlace] = useState({ city: "", country: "" });

    useEffect(() => {
        //   ------------<get the country + city>-------------------
        const getCountryData = async () => {
            try {
                const found = await detectLocation();
                if (!found || (!found.city && !found.country)) return;
                setPlace({ city: found.city || "", country: found.country || "" });

                setUserInfo((lastValue) => ({
                    ...lastValue,
                    country: found.country || lastValue.country,
                    city: found.city || lastValue.city,
                }));
                // keep the server copy in step so received bottles say where
                // they came from
                if (isLoggedIn()) {
                    api.updateMe({ country: found.country, city: found.city }).catch(() => { });
                }
            } catch (error) {
                console.log(error);
            }
        }
        getCountryData()
        sethidHomeIntro(false)

        //    ------------</get the country + city>-------------------

    }, [Conflogin, LoginInputText.Password])
 


    // The auth form lives in a centered modal; this opens/closes it. The page
    // itself shows only the message form by default.
    const [authModalOpen, setAuthModalOpen] = useState(false);
    // A "Sign in" link elsewhere on the site lands here with ?signin=1. Without
    // this the visitor reached the LANDING page with the sign-in form still
    // closed behind a button, and had to find it a second time.
    const [searchParams] = useSearchParams();
    const openedFromLink = useRef(false);
    useEffect(() => {
        if (openedFromLink.current) return;
        const mode = searchParams.get('signin');
        if (mode === '1' || mode === 'signin' || mode === 'login') {
            openedFromLink.current = true;
            setlogin(true);
            setAuthModalOpen(true);
        }
    }, [searchParams]);

    /* ------------------------------------------------ password reset flow
     * step: null (closed) | 'ask' (enter email) | 'code' (enter code + new pw)
     * The server never says whether the account exists, so the UI must not
     * either — it reports the same "if that account exists" wording.
     */
    const [resetStep, setResetStep] = useState(null);
    const [resetIdent, setResetIdent] = useState("");
    const [resetCode, setResetCode] = useState("");
    const [resetPw, setResetPw] = useState("");
    const [resetMsg, setResetMsg] = useState("");
    const [resetBusy, setResetBusy] = useState(false);

    const submitForgot = async () => {
      if (resetBusy) return;
      const ident = resetIdent.trim();
      if (!ident) { setResetMsg("Enter the email or username you signed up with."); return; }
      setResetBusy(true);
      setResetMsg("");
      try {
        const r = await api.forgotPassword(ident);
        setResetStep("code");
        setResetMsg(
          r && r.delivery === "email"
            ? "If that account exists, a 6-digit code is on its way. It expires in 15 minutes."
            : "If that account exists, a code has been generated. Ask the site operator for it (no email sender is configured yet)."
        );
      } catch (e) {
        setResetMsg("Could not start the reset. Please try again.");
      } finally {
        setResetBusy(false);
      }
    };

    const submitReset = async () => {
      if (resetBusy) return;
      if (!/^\d{6}$/.test(resetCode.trim())) { setResetMsg("The code is 6 digits."); return; }
      if (resetPw.length < PASSWORD_MIN) { setResetMsg("Your new password must be at least " + PASSWORD_MIN + " characters."); return; }
      {
        const weak = checkPasswordStrength(resetPw, { userName: resetIdent.trim(), email: resetIdent.trim() });
        if (weak) { setResetMsg(weak); return; }
      }
      setResetBusy(true);
      setResetMsg("");
      try {
        const r = await api.resetPassword(resetIdent.trim(), resetCode.trim(), resetPw);
        const user = saveSession({ token: r.token, user: r.user });
        // A reset signs the user straight in, so the in-memory profile has to be
        // refreshed too — otherwise it still holds whatever was there before
        // (often nothing) and the new session's avatar never reaches the header.
        if (user) {
          setUserInfo((last) => ({
            ...last,
            userName: user.userName || last.userName,
            email: user.email || '',
            avatar: user.avatar || '',
            notifyEmail: !!user.notifyEmail,
            src: user.photo || last.src,
          }));
        }
        setResetStep(null);
        setResetIdent(""); setResetCode(""); setResetPw("");
        navigate(afterLoginPath(), { replace: true });
      } catch (e) {
        setResetMsg(e && e.message ? e.message : "That code is not valid or has expired.");
      } finally {
        setResetBusy(false);
      }
    };


    const [PasswordEye, setPasswordEye] = useState(true);
    const [password, setPassword] = useState("password");

    const Eye = () => {
        if (password == "password") {
            setPassword("text");
            setPasswordEye(false);

        }
        else {
            setPassword("password");
            setPasswordEye(true);

        }
    }


    const [ConfirmPasswordEye, setConfirmPasswordEye] = useState(true);
    const [ConfirmPassword, setConfirmPassword] = useState("password");

    const Eye1 = () => {
        if (ConfirmPassword == "password") {
            setConfirmPassword("text");
            setConfirmPasswordEye(false);

        }
        else {
            setConfirmPassword("password");
            setConfirmPasswordEye(true);

        }
    }


    const goToSignUp = () => {
        errorHandel("anyError", false)
        setPassword("password");
        setPasswordEye(true);
        setLoginInputText((lastValue) => {
            return {
                ...lastValue,
                UserName: "",
                Password: ""

            }
        });
        setlogin(false);

    }

    const goToLogIn = () => {
        errorHandel("anyError", false);
        setPassword("password");
        setPasswordEye(true);
        setSignUpInputText((lastValue) => {
            return {
                ...lastValue,
                UserName: "",
                Email: "",
                Password: "",
                ConfirmPassword: ""
            }
        });
        setlogin(true)

    }

    const inputLogInEvent = (event) => {

        const name = event.target.name;
        const value = event.target.value;
        errorHandel("anyError", false)

        setLoginInputText((lastValue) => {
            return {
                ...lastValue,
                [name]: value
            }
        });

    }
    const inputSignUpEvent = (event) => {

        const name = event.target.name;
        const value = event.target.value;
        errorHandel("anyError", false)

        setSignUpInputText((lastValue) => {
            return {
                ...lastValue,
                [name]: value
            }
        });

    }
    const errorHandel = (name, value) => {

        setError((lastValue) => {
            return {
                ...lastValue,
                [name]: value
            }
        })
    }
    const navigate = useNavigate();

    const confirmLogIn = (e) => {

        e.preventDefault();

        if (LoginInputText.UserName == "" || LoginInputText.Password == "") {
            setError((lastValue) => {
                return { ...lastValue, error: "*Please enter all fields correctly", anyError: true }
            })
            return;
        }

        api.login(LoginInputText.UserName, LoginInputText.Password)
            .then((session) => {
                const user = saveSession(session);
                setUserInfo((lastValue) => {
                    // Copy EVERY profile field the session carries, not a hand-
                    // picked subset. This block used to omit `avatar`, so a mark
                    // picked in the editor was written to the server but the
                    // running app kept the old one: the header showed the wrong
                    // symbol until a full reload, and anything reading the
                    // avatar (profile page, editor) disagreed with the server.
                    return {
                        ...lastValue,
                        userName: user.userName || lastValue.userName,
                        email: user.email || '',
                        avatar: user.avatar || '',
                        notifyEmail: !!user.notifyEmail,
                        src: user.photo || lastValue.src,
                        password: LoginInputText.Password
                    }
                })
                errorHandel("anyError", false)
                setConflogin(!Conflogin);
                // If the guard bounced you off a protected page, go back there
                // instead of the home page — otherwise the redirect forgets why
                // it happened.
                navigate(afterLoginPath('/Home'), { replace: true });
            })
            .catch((err) => {
                setError((lastValue) => {
                    return { ...lastValue, error: "*" + err.message, anyError: true }
                })
            })


    }
    const confirmSignUp = (e) => {
        e.preventDefault();
        // Email is OPTIONAL at signup. Only username + password are required.
        // If an email IS typed it must still look like one, so a typo cannot
        // silently become an unreachable address on the account.
        const typedEmail = (SignUpInputText.Email || "").trim();
        const emailOk = typedEmail === "" || typedEmail.includes('@');
        setSvcMsg("");
        if (SignUpInputText.UserName == "" || SignUpInputText.Password == ""
            || SignUpInputText.Password != SignUpInputText.ConfirmPassword
            || !emailOk) {
            setError((lastValue) => {
                return { ...lastValue, error: "*Please enter all fields correctly (email is optional)", anyError: true }
            })
            return;
        }
        // Strength is checked before the request so the user gets the reason
        // instantly. The server runs the same rules regardless — this is the
        // friendly copy, not the security one.
        const weak = checkPasswordStrength(SignUpInputText.Password, {
            userName: SignUpInputText.UserName,
            email: typedEmail,
        });
        if (weak) {
            setError((lastValue) => {
                return { ...lastValue, error: "*" + weak, anyError: true }
            })
            return;
        }
        // Wait for the server to say whether the gate is armed. Without this a
        // fast click posts before /api/health answers and sends an empty token.
        if (!captcha.ready) return;
        // getToken() asks the widget itself rather than trusting React state:
        // Cloudflare can hand back a token a beat before the state update lands,
        // and submitting "" in that window fails a challenge the user passed.
        // A token is issued only after the challenge is solved and is good for
        // one signup, so stopping here gives a plain instruction instead of a
        // server round-trip that is certain to fail.
        const captchaToken = captcha.getToken();
        if (captcha.enabled && !captchaToken) {
            setError((lastValue) => {
                return { ...lastValue, error: "*Please complete the verification box below", anyError: true }
            })
            return;
        }
        api.register(SignUpInputText.UserName, typedEmail, SignUpInputText.Password, place, captchaToken)
            .then((session) => {
                saveSession(session);
                goToLogIn()
            })
            .catch((err) => {
                // The token was spent by that attempt (or expired). Hand back a
                // fresh challenge so the retry is not guaranteed to fail again.
                if (captcha.enabled) captcha.reset();
                /* A 503/429/network/captcha failure is the service's fault,
                   not the typist's: it goes in the banner at the top of the
                   card, never next to a field. Everything else (name taken,
                   weak password, bad format) stays inline. */
                const msg = String((err && err.message) || "");
                const status = err && err.status;
                const isService =
                    status === 503 || status === 429 ||
                    /temporarily unavailable|too many|rate limit|cannot reach the server|verification challenge|no response|internal server error/i.test(msg);
                if (isService) {
                    setSvcMsg(
                        /temporarily unavailable|verification challenge|no response/i.test(msg)
                            ? "Signup is paused right now. This is not your password. Try again later."
                            : /too many|rate limit/i.test(msg)
                                ? "Too many attempts in a row. Wait a minute, then try again. Your details are safe."
                                : "We could not reach the server. Check your connection and try again - your details are still here."
                    );
                    setError((lastValue) => ({ ...lastValue, anyError: false }));
                } else {
                    setSvcMsg("");
                    setError((lastValue) => ({ ...lastValue, error: "*" + msg, anyError: true }));
                }
            })

    }
    //   ------------<auto login on return>-------------------
    // A returning visitor still has a session in localStorage. Verify it with
    // the server and go straight to /Home; if the token is stale, clear it and
    // leave the visitor on the form. Without this the login form showed every
    // time even though the user was already signed in.
    useEffect(() => {
        if (!isLoggedIn()) return;
        let alive = true;
        api.me()
            .then((user) => {
                if (!alive) return;
                setUserInfo((lastValue) => ({
                    ...lastValue,
                    email: user.email || lastValue.email,
                    src: user.photo || lastValue.src,
                    userName: user.userName || lastValue.userName,
                    avatar: user.avatar || lastValue.avatar,
                    notifyEmail: !!user.notifyEmail,
                    /* TASK 5E-5 (G-2). The delete-account panel needs to know
                     * whether this account has a password at all: a Google-only
                     * row has none, so asking for one can only ever produce a
                     * 403. Those two facts are copied here because this
                     * hydration is the ONLY place /api/me reaches redux on a
                     * returning visit, and without them the panel falls back to
                     * the password branch for every account. */
                    hasPassword: !!user.hasPassword,
                    google: !!user.google,
                }));
                /* The redux initialiser rebuilds userInfo from a whitelist read
                 * out of localStorage, so these two facts have to be written
                 * there as well or they are lost on the next page load. Only
                 * shape flags are stored; no credential material. */
                saveStoredUser({ hasPassword: !!user.hasPassword, google: !!user.google });
                navigate(afterLoginPath('/Home'), { replace: true });
            })
            .catch(() => {
                // stale/broken token — drop it so the user can log in cleanly
                clearSession();
            });
        return () => { alive = false; };
    }, []);
    //   ------------</auto login on return>-------------------

    return (

        <div className="FisrtPage">
            {/* The landing page had no top-level heading at all: the two <h1>s
                in this file live inside the sign-in / sign-up panels and are
                only mounted once the modal opens. */}
            <h1 className="sr-only">SecretSail — send a message to the sea</h1>

            <Player autoPlay={clipAutoplay()} loop muted playsInline preload={clipPreload()} aspectRatio="16:9" poster={CLIP_POSTER} src={clipSource()} className="Video">
            </Player>

            {/* the brand: the mark alone in the top-left, matching the in-app
                header. The wordmark and tagline that used to sit beside it were
                removed (2026-11-09) — the mark carries the brand on every page.
                aria-label keeps the link named for a screen reader, since the
                image itself is decorative (alt=""). */}
            <NavLink to="/" className="landingBrand" style={{ textDecoration: 'none' }} aria-label="SecretSail">
                <span className="landingLogo"><img src={Logo} alt="" /></span>
            </NavLink>

            {/* Entry point to the public sea. Lives on the landing page itself,
                NOT inside the login form: an anonymous visitor should be able to
                browse the sea without opening an auth modal first. The sea is
                readable with no account (the anonymous map view). */}
            <NavLink to="/Sea" className="landingSeaBtn">
                <span className="landingSeaWave" aria-hidden="true">🌊</span>
                <span className="landingSeaText">
                    <b>The sea</b>
                    <i>see the bottles adrift</i>
                </span>
            </NavLink>

            {/* the sea fills the screen; a small Log in / Sign up button sits in
                the top-right corner and opens the auth form as a centered modal,
                so the message form is the only thing on the page by default.

                The pill is rendered at the END of the page (see below) in
                `.landingAuthSlot`, so it can sit on the same centred axis as
                the Send button. It is still the exact same control — the modal
                state and handler are identical; only the position moved. */}

            {/* A quiet, always-optional tip jar — bottom-left, nowhere near
                the Log in button and therefore impossible to hit by accident.
                The site and every message stay free; this only asks, it never
                gates anything. Drawn as a treasure chest because that is the
                project's own image: something valuable sealed and left to the
                sea. Shared component, so the signed-in page shows the same
                one rather than a second, drifting copy. */}
            <SupportButton variant="floating" />

            {/* The music control.

                This is the SAME button as the signed-in header, and it now
                sits where that one does: in the top bar, left of the account
                mark and cleat, centred on the 68px bar. It used to be a
                separate bottom-left pill with a different shape, so a visitor
                and a member saw two different controls for one feature. */}
            <div className="landingBar">
                {/* No logo here. The brand lockup (.landingBrand) already sits
                    top-left at 22px; the bar used to render a SECOND copy of
                    the same 42px circle 22px to its right, which read as two
                    overlapping tiles and crowded the "SecretSail" wordmark.
                    The bar now carries only the music control, right-aligned. */}
                <span className="landingBarSpacer" />
                <MusicButton />
            </div>

            {/* The dismissible info bar greets every fresh visit; it sits just
                above the message form and resets on each page load. */}
            <div className="landingIntro">
                <IntroBar seconds={2} />
            </div>

            {/* TASK 5E-4 (G-1). After a successful account deletion the browser
                is sent here with a one-shot marker in sessionStorage. Read it
                once and show the confirmation, otherwise the member lands on a
                perfectly normal home page with no sign that the destructive
                action they just took did anything at all. */}
            {accountDeleted && (
                <div className="landingNotice" role="status" aria-live="polite">
                    <span>Your account was deleted. Nothing about you is stored
                        any more.</span>
                    <button
                        type="button"
                        onClick={() => setAccountDeleted(false)}
                        aria-label="Dismiss this notice"
                    >&times;</button>
                </div>
            )}

            {authModalOpen && (
                <div className="authScrim" onClick={() => setAuthModalOpen(false)}>
                    <div className="authModal" onClick={(e) => e.stopPropagation()}>
                        <button
                            className="authClose"
                            onClick={() => setAuthModalOpen(false)}
                            aria-label="Close"
                        >&times;</button>

                        <div className="LogInform">

                    {/* -----------------------------------<LOGIN>------------------------------------------- */}
                    {login &&
                        <div className="LogIn" >
                            <div className="header">
                                <h1>Log In</h1>
                                <p>Please enter your registered information</p>
                            </div>

                            <form>
                                {Error.anyError == true &&
                                    <div className="error">{Error.error}</div>
                                }

                                <div className="input">
                                    <i className="fa fa-user" aria-hidden="true"></i>
                                    <input type="text"
                                        placeholder="Username"
                                        name="UserName"
                                        value={LoginInputText.UserName}
                                        onChange={inputLogInEvent} />


                                </div>

                                <div className="input">
                                    <i className="fa fa-lock"
                                        aria-hidden="true"></i>
                                    <input type={password}
                                        placeholder="Password"
                                        name="Password"
                                        value={LoginInputText.Password}
                                        onChange={inputLogInEvent} />
                                    <i onClick={Eye} className={`fa ${PasswordEye ? "fa-eye-slash" : "fa-eye"}`} ></i>

                                </div>
                                <input className="signup-btn" type="submit" value="LOG IN" onClick={confirmLogIn} />

                            </form>

                            <div className="authDivider"><span>New to SecretSail?</span></div>

                            <button type="button" className="authSignupCta" onClick={() => goToSignUp()}>
                                Create an account
                            </button>
                            <p className="authSignupNote">Free. No email needed to start.</p>

                            <p className="authForgot">
                                <a onClick={() => { setResetStep('ask'); setResetMsg(''); }}>Forgot password?</a>
                            </p>
                            
                            <Modal show={resetStep !== null} onHide={() => setResetStep(null)} size='lg' className="modle" centered>

                                <Modal.Body>
                                    <h3 style={{ marginTop: 0 }}>Reset your password</h3>
                                    {resetStep === 'ask' && (
                                        <div>
                                            <p style={{ fontSize: '0.92em', opacity: 0.8 }}>
                                                Enter the email or username on your account. We'll send a 6-digit code that expires in 15 minutes.
                                            </p>
                                            <input
                                                type="text"
                                                placeholder="Email or username"
                                                value={resetIdent}
                                                onChange={(e) => setResetIdent(e.target.value)}
                                                style={{ width: '100%', padding: '10px', borderRadius: '6px', border: '1px solid #555', marginBottom: '10px' }}
                                            />
                                        </div>
                                    )}
                                    {resetStep === 'code' && (
                                        <div>
                                            <p style={{ fontSize: '0.92em', opacity: 0.8 }}>
                                                Enter the 6-digit code, then choose a new password.
                                            </p>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                maxLength={6}
                                                placeholder="6-digit code"
                                                value={resetCode}
                                                onChange={(e) => setResetCode(e.target.value.replace(/\D/g, ''))}
                                                style={{ width: '100%', padding: '10px', borderRadius: '6px', border: '1px solid #555', marginBottom: '10px', letterSpacing: '4px' }}
                                            />
                                            <input
                                                type="password"
                                                placeholder="New password"
                                                value={resetPw}
                                                onChange={(e) => setResetPw(e.target.value)}
                                                style={{ width: '100%', padding: '10px', borderRadius: '6px', border: '1px solid #555', marginBottom: '10px' }}
                                            />
                                        </div>
                                    )}
                                    {resetMsg && (
                                        <p style={{ fontSize: '0.88em', color: resetStep === 'code' ? '#9fd0a8' : '#f0b6b6' }}>
                                            {resetMsg}
                                        </p>
                                    )}
                                </Modal.Body>
                                <Modal.Footer dir="auto">
                                    <Button className="btn btn-calendar-modal-cancel" style={{ background: '#888', border: 'none' }}
                                        onClick={() => { setResetStep(null); setResetMsg(''); }}>
                                        Cancel
                                    </Button>
                                    {resetStep === 'ask' && (
                                        <Button className="signup-btn" style={{ width: 'auto', padding: '0 22px' }}
                                            disabled={resetBusy} onClick={submitForgot}>
                                            {resetBusy ? 'Sending…' : 'Send code'}
                                        </Button>
                                    )}
                                    {resetStep === 'code' && (
                                        <Button className="signup-btn" style={{ width: 'auto', padding: '0 22px' }}
                                            disabled={resetBusy} onClick={submitReset}>
                                            {resetBusy ? 'Saving…' : 'Set new password'}
                                        </Button>
                                    )}
                                </Modal.Footer>
                            </Modal>


                        </div>

                    }

                    {/* ---------------------------</LOGIN>---------------------------- */}


                    {/* -----------------------------<SIGNUP>--------------------------- */}
                    {!login &&
                        <div className="SignUp">
                            <div className="header">
                                <h1>Create an Account</h1>

                            </div>
                            {/* Service failures (503 / 429 / network / captcha)
                                are NOT the user's mistake, so they never use the
                                inline field-error style. role=alert + aria-live
                                so a screen reader announces it once. */}
                            {svcMsg ? (
                                <div className="svcBanner" role="alert" aria-live="assertive">
                                    <span className="svcTag">Service</span>
                                    <span className="svcText">{svcMsg}</span>
                                </div>
                            ) : null}
                            {Error.anyError == true &&
                                <div className="error" id="signupFieldError">{Error.error}</div>
                            }

                            <form>
                                <div className="input">
                                    <i className="fa fa-user" aria-hidden="true"></i>
                                    <input type="text"
                                        placeholder="Username"
                                        name="UserName"
                                        aria-label="Username"
                                        value={SignUpInputText.UserName}
                                        onChange={inputSignUpEvent}
                                    />

                                </div>
                                {nameTouched && renderChecks(nameRules)}
                                <div className="input">
                                    <i className="fa fa-envelope" aria-hidden="true"></i>
                                    <input type="email"
                                        placeholder="Email (optional)"
                                        name="Email"
                                        value={SignUpInputText.Email}
                                        onChange={inputSignUpEvent} />

                                </div>
                                <div className="input">
                                    <i className="fa fa-lock" aria-hidden="true"></i>
                                    <input type={password}
                                        placeholder="Password"
                                        name="Password"
                                        aria-label="Password"
                                        value={SignUpInputText.Password}
                                        onChange={inputSignUpEvent} />
                                    <i onClick={Eye} className={`fa ${PasswordEye ? "fa-eye-slash" : "fa-eye"}`} ></i>

                                </div>
                                {passTouched && renderChecks(passRules)}
                                <div className="input">
                                    <i className="fa fa-lock" aria-hidden="true"></i>
                                    <input type={ConfirmPassword}
                                        placeholder="Confirm Password"
                                        name="ConfirmPassword"
                                        aria-label="Confirm password"
                                        value={SignUpInputText.ConfirmPassword}
                                        onChange={inputSignUpEvent} />
                                    <i onClick={Eye1} className={`fa ${ConfirmPasswordEye ? "fa-eye-slash" : "fa-eye"}`} ></i>

                                </div>
                                {/* Bot check. Renders nothing at all unless the
                                    server reports Turnstile keys are configured,
                                    so the form looks and behaves exactly as
                                    before until the two keys are set. */}
                                {captcha.widget}
                                <input className="signup-btn" type="submit" value="SIGN UP" onClick={confirmSignUp} />


                            </form>

                            {/* The old footer was a 14px sentence link in #0074b3 —
                                a dark blue on the frosted card, which reads as
                                nearly invisible over the bright sea. It is now
                                the mirror of the login panel: a divider, then
                                the same bright glass pill the login panel uses
                                for "Create an account", so both doors between
                                the two forms look and weigh the same. */}
                            <div className="authDivider"><span>Already have an account?</span></div>

                            <button type="button" className="authSignupCta" onClick={() => goToLogIn()}>
                                Log in
                            </button>
                            <p className="authSignupNote">Welcome back, sailor.</p>
                        </div>
                    }

                    {/* -----------------------</signup>------------------------------ */}


                        </div>

                    </div>
                </div>
            )}

            <div className="SendMessage" style={{ zIndex: 1 }}>
                <SendMessage />
            </div>

            {/* Log in / Sign up now sits UNDER the form, on its own quiet line,
                sized down so it reads as a secondary door rather than a
                co-equal action to Send. It is still the same control with the
                same handler — only its place and weight changed. */}
            <button className="authOpenBtn" onClick={() => setAuthModalOpen(true)}>
                Log in / Sign up
            </button>


        </div>


    );
}

export default LogInAndSignup;