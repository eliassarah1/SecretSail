import React, { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { useBetween } from "use-between";
import Logo from '../../../photo/logo.jpg'
import './Header.css'
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import api, { clearSession, isLoggedIn, authState, onAuthChange } from '../../../api';
import { avatarGlyphFor } from '../../../lib/avatars';
import MusicButton from '../../musicButton/musicButton';
import { warmBook } from '../../../pdf/bookDownload';
import BookMenu from './BookMenu';

/**
 * The nav bar.
 *
 * It carries the story, not the database. The three links are the arc a bottle
 * takes — the ones you threw (Your Bottles), the one that drifted to your
 * shore (Ashore), and the open sea everyone shares (The Sea).
 *
 * They don't sit in a row. They hang: a rope drops from the cleat in the bar's
 * right corner, ends in a corked bottle, and the three links are tied one
 * beneath the other in a chain — each linked to the one above it, the whole
 * chain swinging on the single line. Closed, the line is hauled away and
 * nothing shows. Motion is CSS-only (no JS animation loops).
 */
const Header = () => {

    const navigate = useNavigate();
    const { pathname } = useLocation();

    // Sound is navigation chrome on the signed-in pages, but the public Sea
    // page has its own full-bleed map and should stay uncluttered — the user
    // asked for the button everywhere EXCEPT there.
    const onSea = pathname.startsWith('/Sea');
    const showMusic = !onSea;

    // <get the data from reducers>
    const state = useSelector((state) => state.data);
    const { userInfo, setUserInfo } = useBetween(state.useShareState);

    // The account button shows the user's MARK (the avatar they picked), not a
    // photo. BUGFIX: this button used to read `userInfo.src` — a photo URL that
    // the avatar system never writes — so it fell through to the grey person
    // icon no matter which mark was chosen. Avatars are stored as an id
    // (`userInfo.avatar`, e.g. "wave") and rendered as a glyph, exactly as the
    // Profile page does, so the two can never disagree.
    // </get the data from reducers>

    const avatarGlyph = avatarGlyphFor(userInfo);

    // The "Washed Up" link carries a live count of bottles waiting in the
    // reader's inbox — the one number in the bar worth showing. Loaded once on
    // mount; a failure just leaves the badge off, never breaks the nav.
    const [inboxCount, setInboxCount] = useState(0);
    useEffect(() => {
        if (!isLoggedIn()) return;
        let cancelled = false;
        api.messages('received')
            .then((res) => {
                if (!cancelled) setInboxCount((res.messages || []).length);
            })
            .catch(() => { });
        return () => { cancelled = true; };
    }, []);

    const [menuOpen, setMenuOpen] = useState(false);
    const [ropOpen, setRopOpen] = useState(false);

    // SHARED auth state (2026-10-29). The header used to decide "am I signed in?"
    // from cached localStorage on its own, while the Sea page decided from the
    // token. When the server retired a token the two disagreed: the header kept
    // showing the account menu over a page that had fallen back to anonymous.
    // Both now read the SAME state, so a session that ends is reflected
    // everywhere at once — and the Sea can show its "sign in again" banner
    // against a header that already agrees you are signed out.
    const [auth, setAuth] = useState(() => authState());
    useEffect(() => {
        const sync = () => setAuth(authState());
        const off = onAuthChange(sync);
        window.addEventListener('focus', sync);
        window.addEventListener('storage', sync);
        return () => {
            off();
            window.removeEventListener('focus', sync);
            window.removeEventListener('storage', sync);
        };
    }, []);
    const signedIn = auth.status === 'in';

    // The public sea is a broadcast, not a directory: a visitor who is not
    // signed in gets the map and the one sign-in nudge, never a nav rig to
    // drop or an account card to open — there is nothing behind either of them
    // for a visitor with no account. Only /Sea, and only while signed out; a
    // signed-in Sea keeps both, every other page is untouched.
    const anonSeaChrome = onSea && !signedIn;

    // ---- keepsake book -----------------------------------------------------
    // Offered on both bottle pages, but they are not the same thing: on Your
    // Bottles the panel binds a book you can download, on Ashore it only
    // filters the list. The PDF is warmed for the sent box alone, so a reader
    // opening Ashore downloads nothing they did not ask for.
    const [bookOpen, setBookOpen] = useState(false);
    const onBottlesPage = pathname === '/SendMessages' || pathname === '/ReceivedMessages';
    useEffect(() => {
        if (pathname === '/SendMessages' && isLoggedIn()) warmBook();
    }, [onBottlesPage]);
    // Never leave the panel hanging when the page changes under it.
    useEffect(() => { setBookOpen(false); }, [pathname]);

    // true only during the ~.6s the rig is being hauled back up. It runs the
    // one-shot "settle" animations so the swing eases to rest instead of the
    // whole chain snapping 4deg the instant you close it mid-swing. Pure CSS
    // can't ease out of a removed animation, hence this one flag — no loop.
    const [ropClosing, setRopClosing] = useState(false);

    const handleLogOut = () => {
        // F2: the session is an HttpOnly cookie now, so dropping local storage is
        // not a logout on its own — the cookie would keep working until it
        // expired. api.logout() tells the server (bumping token version and
        // clearing the cookie) and then clears local state whatever the reply.
        // The redirect stays immediate so the menu never appears stuck.
        api.logout().catch(() => {});
        clearSession();
        setUserInfo((lastValue) => {
            return { ...lastValue, userName: "", email: "", password: "" }
        })
        navigate('/LogInAndSignUp', { replace: true });
    }

    const body = document.querySelector("body");
    body.style.background = 'none';

    // Close the account menu whenever the rope-menu opens, and vice versa, so
    // the two overlays never fight for the same corner.
    const toggleRope = () => {
        setMenuOpen(false);
        setRopOpen((v) => {
            if (v) {
                // hauling it up: run the settle animation for the retract window
                setRopClosing(true);
                window.clearTimeout(toggleRope._t);
                toggleRope._t = window.setTimeout(() => setRopClosing(false), 700);
            }
            return !v;
        });
    }

    // Any close that isn't a re-toggle (scrim tap, link click) still has to run
    // the settle animation, or the rig would snap when hauled up those ways too.
    const closeRope = () => {
        setRopOpen((v) => {
            if (v) {
                setRopClosing(true);
                window.clearTimeout(closeRope._t);
                closeRope._t = window.setTimeout(() => setRopClosing(false), 700);
            }
            return false;
        });
    }

    // The journey, in order, as it hangs down the chain: it starts by writing
    // one (Send a Message), then the ones you threw (Your Bottles), the one that
    // drifted to your shore (Washed Up), and the open sea everyone shares (The Sea).
    const links = [
        { to: '/Home', label: 'Send a Message', sub: 'write a secret and set it adrift' },
        { to: '/SendMessages', label: 'Your Bottles', sub: 'the secrets you set adrift' },
        { to: '/ReceivedMessages', label: 'Ashore', sub: 'bottles that landed on your shore', badge: inboxCount },
        { to: '/Sea', label: 'The Sea', sub: 'every bottle still adrift' },
    ];

    return (

        <div className="Header" style={{ zIndex: 40 }}>

            <div className="seaBar">

                {/* The wordmark and tagline that used to sit beside this mark are
                    gone (2026-11-09): the logo alone carries the bar on every
                    page. The link keeps an accessible name of its own, because
                    the image is decorative (alt="") and a nameless "link" is
                    useless to a screen reader. */}
                <NavLink to="/Home" className="brand" style={{ textDecoration: 'none' }} aria-label="SecretSail">
                    <span className="brandLogo"><img src={Logo} alt="" /></span>
                </NavLink>

                <span className="barSpacer" />

                {/* The music toggle sits left of the avatar, matching the public
                    page's control. It is hidden on /Sea only: that map wants
                    the whole screen, and the user asked for sound everywhere
                    except there. */}
                {showMusic && <MusicButton className="headerMusic" />}
{onBottlesPage && isLoggedIn() && (
                    <div className="account bookWrap">
                        <button
                            type="button"
                            className={'headerBook' + (bookOpen ? ' isOpen' : '')}
                            onClick={() => setBookOpen((v) => !v)}
                            aria-haspopup="dialog"
                            aria-expanded={bookOpen}
                            title="Keepsake book — choose what goes in it"
                            aria-label={pathname === '/SendMessages' ? 'Keepsake book — choose message types to print' : 'Keepsake book — choose message types to show'}
                        >
                            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                                <path d="M8.6 4.3h10.1a1 1 0 0 1 1 1v13.4a1 1 0 0 1-1 1H8.6z" fill="#f4e6c2" stroke="#c2a978" strokeWidth=".55" />
                                <path d="M4.2 3.1h7.9a1.3 1.3 0 0 1 1.3 1.3v15.2a1.3 1.3 0 0 1-1.3 1.3H4.2z" fill="#7a4a26" />
                                <path d="M4.2 3.1h2.1v17.8H4.2z" fill="#5a3317" />
                                <path d="M6.3 6.6h4.9M6.3 16.6h4.9" stroke="#d9ae5c" strokeWidth="1.05" strokeLinecap="round" />
                                <path d="M7.4 4.6h2.6M7.4 19.4h2.6" stroke="#c99a48" strokeWidth=".7" strokeLinecap="round" opacity=".9" />
                                <rect x="12.5" y="10.4" width="3.6" height="3.1" rx=".7" fill="#d9ae5c" stroke="#a97f33" strokeWidth=".5" />
                            </svg>
                        </button>
                        {bookOpen && (
                            <>
                                <div className="menuScrim" onClick={() => setBookOpen(false)} />
                                <BookMenu onClose={() => setBookOpen(false)} />
                            </>
                        )}
                    </div>
                )}

                {!anonSeaChrome && (<>
                <div className="account">
                    <button
                        className="avatarBtn"
                        onClick={() => { closeRope(); setMenuOpen((v) => !v); }}
                        aria-label="Your account"
                    >
                        {avatarGlyph
                            ? <span className="avatarGlyphMark" aria-hidden="true">{avatarGlyph}</span>
                            : userInfo && userInfo.src
                            ? <img src={userInfo.src} alt="" />
                            : <span className="avatarFallback"><i className="fa fa-user" aria-hidden="true"></i></span>}
                    </button>
                    {menuOpen && (
                        <>
                            <div className="menuScrim" onClick={() => setMenuOpen(false)} />
                        <div className="accountMenu">
                            <span className="amCord" aria-hidden="true" />
                            {signedIn ? (
                                <>
                                    <NavLink
                                        to="/Profile"
                                        className="amItem"
                                        onClick={() => setMenuOpen(false)}
                                    >
                                        <span className="amIco amIcoProfile" aria-hidden="true" />
                                        <span className="amText">
                                            Profile
                                            <span className="amSub">your mark and your log</span>
                                        </span>
                                    </NavLink>
                                    <button type="button" className="amItem" onClick={handleLogOut}>
                                        <span className="amIco amIcoOut" aria-hidden="true" />
                                        <span className="amText">
                                            Log out
                                            <span className="amSub">leave the shore</span>
                                        </span>
                                    </button>
                                </>
                            ) : (
                                <NavLink
                                    to="/LogInAndSignUp"
                                    className="amItem"
                                    onClick={() => setMenuOpen(false)}
                                >
                                    <span className="amIco amIcoIn" aria-hidden="true" />
                                    <span className="amText">
                                        Sign in
                                        <span className="amSub">pick up where you left off</span>
                                    </span>
                                </NavLink>
                            )}
                        </div>
                        </>
                    )}
                </div>

                {/* the cleat: the rope is tied off here. Click to let it out. */}
                <button
                    className={'cleatBtn' + (ropOpen ? ' open' : '')}
                    onClick={toggleRope}
                    title={ropOpen ? 'Haul the menu up' : 'Drop the menu'}
                    aria-label={ropOpen ? 'Haul the menu up' : 'Drop the menu'}
                    aria-expanded={ropOpen}
                >
                    <span className="spark" />
                    <span className="cleat" />
                    <span className="stub" />
                    <span className="lbl">Menu</span>
                </button>
                </>)}

            </div>

            {/* the rope-menu overlay: one assembled rig (rope -> bottle -> chain)
                that is lifted, as a whole, from hidden behind the bar down into
                place. All three hang on their final geometry at all times; only
                the wrapper moves, so they never read as separate pieces. */}
            <div className={'dropStage' + (ropOpen ? ' open' : '') + (ropClosing ? ' settling' : '')}>
                <div className="scrim" onClick={closeRope} />

                <div className="dropRig">
                    <div className="rope" />

                    <div className="hangRack">
                        {links.map((l) => (
                            <div className="hangItem" key={l.to}>
                                <NavLink
                                    to={l.to}
                                    className={({ isActive }) => 'plink' + (isActive ? ' active' : '')}
                                    onClick={closeRope}
                                >
                                    <span className="bottleIco" aria-hidden="true" />
                                    <span>
                                        {l.label}
                                        <span className="sub">{l.sub}</span>
                                    </span>
                                    {l.badge > 0 && <span className="badge">{l.badge}</span>}
                                </NavLink>
                            </div>
                        ))}
                    </div>
                </div>
            </div>

        </div>

    )
}

export default Header;
