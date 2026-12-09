import React, { useEffect, useMemo, useRef, useState } from "react";
import { useSelector } from "react-redux";
import { useBetween } from "use-between";

import './editProfile.css'
import SandDelete from './SandDelete';
import { api, saveStoredUser, markAccountDeleted } from '../../../api';
import { AVATARS, avatarById } from '../../../lib/avatars';

/**
 * The profile editor.
 *
 * It used to be a stub: the email field was disabled, the password field was
 * pre-filled with the account's own password, and the Save button in Profile.js
 * only wrote to React state — nothing was ever sent to the server, so no edit
 * survived a reload.
 *
 * This version is a real form, organised the way the rest of the page now reads:
 *
 *   1. YOUR MARK   — pick the thing you are, seen at sea
 *   2. HOW TO REACH YOU — optional email + arrival notices
 *   3. PASSWORD    — change it, but only with the current one
 *
 * Every field is backed by PATCH /api/me. Nothing here is decorative.
 */
const EditProfile = ({ onSaved }) => {
    const state = useSelector((state) => state.data);
    const { userInfo, setUserInfo } = useBetween(state.useShareState);

    const [avatar, setAvatar] = useState(null);
    const [email, setEmail] = useState('');
    const [notify, setNotify] = useState(false);

    const [currentPass, setCurrentPass] = useState('');
    const [newPass, setNewPass] = useState('');
    const [confirmPass, setConfirmPass] = useState('');

    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [okMsg, setOkMsg] = useState('');
    const [dirty, setDirty] = useState(false);

    /* ---- delete account (Gate 4, F-G4-3) --------------------------------
     * Two steps on purpose. The first click only reveals the confirm row; the
     * second is the one that erases. `delPass` is the proof of ownership the
     * server demands — a live session alone must not be able to destroy an
     * account. Nothing here is sent until the member types the password. */
    const [delOpen, setDelOpen] = useState(false);
    const [delPass, setDelPass] = useState('');
    const [delWord, setDelWord] = useState('');
    const [deleting, setDeleting] = useState(false);
    const [delError, setDelError] = useState('');
    const DEL_WORD = 'DELETE';

    /* TASK 5E-4 (G-2). The server only accepts a password for accounts that
     * have one; a Google-only row is validated against a live Google
     * credential instead, which this tab cannot mint on its own. Asking for a
     * password we know is absent would just walk the member into a guaranteed
     * 403, so the panel says what to do instead. `hasPassword` is advisory
     * metadata from /api/me, not a security decision - the server still
     * demands the real credential. */
    const needsGoogleProof = !!userInfo.google && !userInfo.hasPassword;

    /* TASK 5E-4 (G-4). Opening the confirmation panel should put the keyboard
     * where the next action is, not leave focus on the button that was just
     * pressed. Escape must back out of the panel WITHOUT erasing anything and
     * without closing the whole editor. Keys are ignored while the request is
     * in flight so a panicked Escape cannot hide a delete that is already
     * committed server-side. */
    const firstFieldRef = useRef(null);
    useEffect(() => {
        if (delOpen && firstFieldRef.current) firstFieldRef.current.focus();
    }, [delOpen]);

    const onPanelKeyDown = (e) => {
        if (e.key !== 'Escape' || deleting) return;
        e.stopPropagation();          // keep the modal from closing underneath
        setDelOpen(false);
        setDelPass('');
        setDelWord('');
        setDelError('');
    };

    const doDelete = async () => {
        setDelError('');
        /* TASK 5E-4 (G-2): a Google-only account has no password on this
         * server, so the password branch can never succeed for it. Rather than
         * offer a button that is guaranteed to fail, send those members down
         * the path that actually works and say so plainly. */
        if (needsGoogleProof) {
            setDelError('This account signs in with Google. Set a password first '
                + '(use “Forgot password” on the sign-in page), then come back '
                + 'and delete the account.');
            return;
        }
        if (!delPass) { setDelError('Enter your current password.'); return; }
        if (delWord.trim().toUpperCase() !== DEL_WORD) {
            setDelError(`Type ${DEL_WORD} in the box to confirm.`);
            return;
        }
        setDeleting(true);
        try {
            await api.deleteAccount({ password: delPass });
            /* The server cleared the cookie and killed every token. Set the
             * one-shot notice BEFORE leaving, because a full page load wipes
             * in-memory state (TASK 5E-4, G-1), then go to the front door. */
            markAccountDeleted();
            window.location.href = '/';
        } catch (err) {
            // A rejected delete leaves the member signed in; the cache is
            // intact now that api.deleteAccount only clears on success.
            setDelError(err.message || 'Could not delete the account.');
            setDeleting(false);
        }
    };

    // Seed from the real account when the panel opens. The password fields stay
    // deliberately blank — the old form echoed the stored password back into an
    // input, which is both wrong and misleading (the server only stores a hash).
    useEffect(() => {
        setEmail(userInfo.email || '');
        setAvatar(userInfo.avatar || null);
        setNotify(!!userInfo.notifyEmail);
        setCurrentPass(''); setNewPass(''); setConfirmPass('');
        setError(''); setOkMsg(''); setDirty(false);
    }, [userInfo.email, userInfo.avatar, userInfo.notifyEmail]);

    const selectedAvatar = useMemo(() => avatarById(avatar), [avatar]);

    // Any edit clears a stale "Saved." so the message never lingers over a
    // changed-but-unsaved form.
    const touch = () => { setOkMsg(''); setError(''); setDirty(true); };

    const save = async (e) => {
        if (e) e.preventDefault();
        setError(''); setOkMsg('');

        const patch = {};

        const cleanEmail = (email || '').trim();
        if (cleanEmail && !cleanEmail.includes('@')) {
            setError('That email address does not look right — it needs an @.');
            return;
        }
        if (cleanEmail !== (userInfo.email || '')) patch.email = cleanEmail;

        if (avatar && avatar !== userInfo.avatar) patch.avatar = avatar;

        if (cleanEmail && !!notify !== !!userInfo.notifyEmail) {
            patch.notifyEmail = !!notify;
        }

        if (newPass || confirmPass || currentPass) {
            if (!currentPass) { setError('Enter your current password to set a new one.'); return; }
            if (newPass.length < 8) { setError('The new password must be at least 8 characters.'); return; }
            if (newPass !== confirmPass) { setError('The new passwords do not match.'); return; }
            patch.password = newPass;
            patch.currentPassword = currentPass;
        }

        if (!Object.keys(patch).length) { setOkMsg('Nothing has changed.'); return; }

        setSaving(true);
        try {
            const updated = await api.updateMe(patch);
            // Write through to localStorage, not just React state — otherwise
            // the new mark survives only until the next page load.
            saveStoredUser({
                email: updated.email,
                avatar: updated.avatar,
                notifyEmail: updated.notifyEmail,
                photo: updated.photo,
                userName: updated.userName,
                createdAt: updated.createdAt,
            });
            setUserInfo((last) => ({
                ...last,
                email: updated.email ?? last.email,
                avatar: updated.avatar ?? last.avatar,
                notifyEmail: updated.notifyEmail ?? last.notifyEmail,
                src: updated.photo || last.src,
                userName: updated.userName || last.userName,
                createdAt: updated.createdAt || last.createdAt,
            }));
            setCurrentPass(''); setNewPass(''); setConfirmPass('');
            setOkMsg('Saved.');
            setDirty(false);
            if (typeof onSaved === 'function') onSaved(updated);
        } catch (err) {
            setError(err.message || 'Could not save the profile.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="EditProfile">
            <form onSubmit={save}>

                <header className="epHead">
                    <h3>Your log</h3>
                    <p>What the sea keeps about you — and what it never does.</p>
                </header>

                {/* ---- 1. the mark ---------------------------------------- */}
                <section className="epSection">
                    <div className="epLabel"><span className="epNum">1</span> Your mark</div>
                    <p className="epHint">
                        Nobody here has a face. Pick the thing you want to be, seen from the shore.
                    </p>

                    <div className="epAvatarGrid">
                        {AVATARS.map((a) => (
                            <button
                                type="button"
                                key={a.id}
                                className={`epAvatar ${avatar === a.id ? 'isPicked' : ''}`}
                                onClick={() => { setAvatar(a.id); touch(); }}
                                title={`${a.name} — ${a.hint}`}
                                aria-pressed={avatar === a.id}
                            >
                                <span className="epAvatarGlyph" aria-hidden="true">{a.glyph}</span>
                                <span className="epAvatarName">{a.name}</span>
                            </button>
                        ))}
                    </div>

                    <p className={`epPickedLine ${selectedAvatar ? '' : 'isMuted'}`}>
                        {selectedAvatar
                            ? <>You are <b>{selectedAvatar.name}</b> — {selectedAvatar.hint}.</>
                            : 'No mark chosen yet — one will be picked for you from your name.'}
                    </p>
                </section>

                {/* ---- 2. how to reach you -------------------------------- */}
                <section className="epSection">
                    <div className="epLabel">
                        <span className="epNum">2</span> How to reach you
                        <span className="epOptional">optional</span>
                    </div>
                    <p className="epHint">
                        An address is the only thing about you SecretSail can hold. It is never
                        shown on a bottle and never given to a reader.
                    </p>

                    <label className="epField">
                        <span>Email</span>
                        <input
                            type="email"
                            placeholder="you@example.com"
                            value={email}
                            onChange={(e) => { setEmail(e.target.value); touch(); }}
                            autoComplete="email"
                        />
                    </label>

                    <label className={`epToggle ${email.trim() ? '' : 'isDisabled'}`}>
                        <span className="epToggleUI" aria-hidden="true"><span className="epKnob" /></span>
                        <span className="epToggleText">
                            Tell me when a bottle reaches my shore
                            {!email.trim() && <i> — add an address first</i>}
                        </span>
                        <input
                            type="checkbox"
                            checked={notify}
                            disabled={!email.trim()}
                            onChange={(e) => { setNotify(e.target.checked); touch(); }}
                        />
                    </label>

                    {/* The "Send a test email" row lived here. It was a
                        diagnostic for the operator, not a setting for the
                        reader: it proved the mail path worked, which is the
                        server's job, and it put a second, unexplained button
                        under a toggle that already says what it does. Removed
                        — the switch above is the whole of the email feature. */}
                </section>

                {/* ---- 3. password ---------------------------------------- */}
                <section className="epSection">
                    <div className="epLabel"><span className="epNum">3</span> Password</div>
                    <p className="epHint">
                        Leave all three blank to keep the password you have.
                    </p>

                    <label className="epField">
                        <span>Current password</span>
                        <input
                            type="password"
                            value={currentPass}
                            onChange={(e) => { setCurrentPass(e.target.value); touch(); }}
                            autoComplete="current-password"
                        />
                    </label>
                    <div className="epTwo">
                        <label className="epField">
                            <span>New password</span>
                            <input
                                type="password"
                                value={newPass}
                                onChange={(e) => { setNewPass(e.target.value); touch(); }}
                                autoComplete="new-password"
                            />
                        </label>
                        <label className="epField">
                            <span>Confirm</span>
                            <input
                                type="password"
                                value={confirmPass}
                                onChange={(e) => { setConfirmPass(e.target.value); touch(); }}
                                autoComplete="new-password"
                            />
                        </label>
                    </div>
                    {confirmPass && newPass && confirmPass !== newPass && (
                        <p className="epInlineWarn">The two new passwords do not match yet.</p>
                    )}
                </section>

                <div className="epFooter">
                    <button type="submit" className="epSaveBtn" disabled={saving || !dirty}>
                        {saving ? 'Saving…' : 'Save changes'}
                    </button>
                    {/* The button is disabled until something is actually edited,
                        but it must not read "Saved" at rest — that claims a change
                        that never happened. The state is explained in words here
                        instead. */}
                    {!dirty && !okMsg && !error && (
                        <p className="epRestNote">Nothing changed yet.</p>
                    )}
                    {error && <div className="error">{error}</div>}
                    {okMsg && !error && <div className="epOk">{okMsg}</div>}
                </div>
            </form>

            {/* ---- 4. delete account ---------------------------------------
                Outside the <form> on purpose: this is not an edit, it is the
                end of the account. A submit button here would let Enter in the
                password field above trigger it. */}
            <section className="epSection epDanger">
                <div className="epLabel"><span className="epNum">4</span> Delete this account</div>
                <p className="epHint">
                    This cannot be undone. Your profile, your password and your
                    login are erased, and your username and email are freed.
                    Bottles you already sent that someone has received stay
                    readable to them — the words are theirs now — but the record
                    no longer points at you. Bottles nobody has received yet are
                    deleted with the account.
                </p>

                {!delOpen ? (
                    <SandDelete onArm={() => { setDelOpen(true); setDelError(''); }} />
                ) : (
                    <div className="epConfirm" onKeyDown={onPanelKeyDown}>
                        <p className="epConfirmQ">
                            {needsGoogleProof
                                ? <>This account signs in with Google. Set a password first,
                                    then come back and delete it.</>
                                : <>Are you sure? Type <strong>{DEL_WORD}</strong> and enter
                                    your current password.</>}
                        </p>
                        {!needsGoogleProof && (
                            <label className="epField">
                                <span>Current password</span>
                                <input
                                    ref={firstFieldRef}
                                    type="password"
                                    value={delPass}
                                    onChange={(e) => setDelPass(e.target.value)}
                                    autoComplete="current-password"
                                    placeholder="Your current password"
                                />
                            </label>
                        )}
                        <label className="epField">
                            <span>Type {DEL_WORD} to confirm</span>
                            <input
                                ref={needsGoogleProof ? firstFieldRef : null}
                                type="text"
                                value={delWord}
                                onChange={(e) => setDelWord(e.target.value)}
                                autoComplete="off"
                                placeholder={DEL_WORD}
                            />
                        </label>
                        {delError && <div className="error">{delError}</div>}
                        <div className="epConfirmRow">
                            <button
                                type="button"
                                className="epDeleteBtn epDeleteFinal"
                                onClick={doDelete}
                                disabled={deleting || (!needsGoogleProof && !delPass) || delWord.trim().toUpperCase() !== DEL_WORD}
                            >
                                {deleting ? 'Deleting…' : 'Delete permanently'}
                            </button>
                            <button
                                type="button"
                                className="epCancelBtn"
                                onClick={() => {
                                    setDelOpen(false); setDelPass(''); setDelWord(''); setDelError('');
                                }}
                                disabled={deleting}
                            >
                                Keep my account
                            </button>
                        </div>
                    </div>
                )}
            </section>
        </div>
    );
};

export default EditProfile;
