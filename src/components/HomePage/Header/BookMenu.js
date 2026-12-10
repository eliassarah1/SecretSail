import React, { useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import { useBetween } from 'use-between';
import { useLocation } from 'react-router-dom';
import api from '../../../api';
import { savePdfBlob } from '../../../pdf/bookDownload';
import BookPaywall from './BookPaywall';

/**
 * The keepsake-book panel that drops from the brass book in the header.
 *
 * It is deliberately the SAME object as the account menu — same cord, same
 * cards, same brass pin — because both hang off one bar. Only the contents
 * differ: a checklist of the message types this sailor actually owns, and a
 * final card that binds the ticked ones.
 *
 * The rows come from the bottles themselves, not from a hard-coded list: if
 * someone has never written a confession it is not offered, and the count on
 * each row is real.
 */
const LABELS = {
    secret: 'Secret',
    confession: 'Confession',
    apology: 'Apology',
    motivation: 'Motivation',
    diary: 'Diary',
    gratitude: 'Gratitude',
    thoughts: 'Thoughts',
};

const labelFor = (type) => LABELS[String(type || '').toLowerCase()] || String(type || 'Other');

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const BookMenu = ({ onClose }) => {
    // The tick state is shared with the message list: the list filters itself
    // from `bookFilter`, so ticking a box here *is* the filter — no Apply
    // button, no second request.
    const state = useSelector((s) => s.data);
    const { bookFilter, setBookFilter } = useBetween(state.useShareState);

    // The book binds the box you are looking at — sent on Your Bottles,
    // received on Ashore — so the panel never lists one box while the page
    // shows another.
    const { pathname } = useLocation();
    const box = pathname === '/ReceivedMessages' ? 'received' : 'sent';
    // The book can only be bound on Your Bottles. On Ashore the panel is a
    // filter and nothing else: a bottle you were sent is not yours to publish,
    // and the page must never offer to hand it out as a file.
    const canBind = box === 'sent';

    const [rows, setRows] = useState(null);
    const [picked, setPicked] = useState({});
    const [busy, setBusy] = useState(false);
    const [mode, setMode] = useState('');       // 'preview' | 'buy' | 'bind'
    const [stage, setStage] = useState('');
    const [error, setError] = useState('');
    /* The two-door payment sheet, opened by the download card. */
    const [payOpen, setPayOpen] = useState(false);
    const [payPlan, setPayPlan] = useState('');
    /* The price and the lock state come from the server, never from the bundle:
     * the number on this button is the number Stripe charges. */
    const [info, setInfo] = useState(null);

    useEffect(() => {
        let cancelled = false;
        api.book()
            .then((res) => { if (!cancelled) setInfo(res); })
            .catch(() => { if (!cancelled) setInfo({ label: '', payments: false, unlocked: false, example: '' }); });
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        let cancelled = false;
        api.messages(box)
            .then((res) => {
                if (cancelled) return;
                const list = res.messages || res || [];
                setRows(list);
                // Everything ticked by default (the full book) — except any
                // style the sailor unticked last time *in this same box*, so
                // the list and the panel never disagree after a reopen, and a
                // tick made on the other box is not carried over.
                const hidden = new Set((bookFilter && bookFilter[box]) || []);
                const next = {};
                list.forEach((m) => { next[m.type] = !hidden.has(m.type); });
                setPicked(next);
            })
            .catch((err) => {
                if (!cancelled) {
                    setRows([]);
                    setError(err && err.message ? err.message : 'could not read your bottles');
                }
            });
        return () => { cancelled = true; };
    }, [box]);

    // One row per type that actually exists, ordered by the app's own list.
    const types = useMemo(() => {
        const counts = {};
        (rows || []).forEach((m) => { counts[m.type] = (counts[m.type] || 0) + 1; });
        const order = Object.keys(LABELS);
        return Object.keys(counts)
            .sort((a, b) => {
                const ia = order.indexOf(String(a).toLowerCase());
                const ib = order.indexOf(String(b).toLowerCase());
                return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
            })
            .map((type) => ({ type, label: labelFor(type), count: counts[type] }));
    }, [rows]);

    const selected = useMemo(
        () => (rows || []).filter((m) => picked[m.type]),
        [rows, picked]
    );

    // Push the ticks to the list on every change — this is the live filtering.
    // Guarded on `rows !== null`: before the bottles arrive `types` is empty and
    // would otherwise wipe a filter that is still in force.
    useEffect(() => {
        if (rows === null) return;
        const next = types.filter((t) => !picked[t.type]).map((t) => t.type);
        setBookFilter((prev) => {
            const prevHidden = (prev && prev[box]) || [];
            const same = prevHidden.slice().sort().join(',') === next.slice().sort().join(',');
            return same ? prev : { ...(prev || {}), [box]: next };
        });
    }, [picked, types, rows, box]);

    const toggle = (type) => setPicked((p) => ({ ...p, [type]: !p[type] }));

    const handleDownload = async () => {
        if (!canBind || busy || !selected.length) return;
        setBusy(true);
        setMode('bind');
        setError('');
        try {
            // Pressed by the SERVER: the file only exists for a paid account.
            // The browser used to build it locally from bottles it already had,
            // which meant the price could be skipped from the console.
            setStage('pressing the book');
            const blob = await api.bookDownload(selected.map((m) => m.id));
            savePdfBlob(blob, 'secretsail-bottles.pdf');
            onClose();
        } catch (err) {
            console.warn('book download failed', err);
            setError(err && err.message ? err.message : 'could not press the book');
        } finally {
            setBusy(false);
            setMode('');
            setStage('');
        }
    };

    /* The free preview: the real book, cut after two bottles, stamped, and
     * closed with a page that names the price. Never blocked and never capped
     * behind a login. */
    const handlePreview = async () => {
        if (!canBind || busy || !selected.length) return;
        setBusy(true);
        setMode('preview');
        setError('');
        try {
            // Pressed by the SERVER now, for the same reason as the paid book:
            // the renderer no longer ships to the browser at all (2026-10-28).
            setStage('cutting the preview');
            const blob = await api.bookPreview(selected.map((m) => m.id));
            savePdfBlob(blob, 'secretsail-preview.pdf');
            onClose();
        } catch (err) {
            console.warn('preview failed', err);
            setError(err && err.message ? err.message : 'could not build the preview');
        } finally {
            setBusy(false);
            setMode('');
            setStage('');
        }
    };

    /* Buy: the server opens a Stripe Checkout page for the plan chosen in the
     * sheet, and we hand the whole tab over to it. Coming back is handled once,
     * globally, by BookReturn. */
    const handleUnlock = async (plan, method) => {
        if (busy) return;
        setBusy(true);
        setMode('buy');
        setPayPlan(plan);
        setError('');
        try {
            const res = await api.bookCheckout(plan, method);
            if (res && res.url) {
                window.location.href = res.url;
                return;                       // leaving the page: keep the spinner
            }
            if (res && res.already) {
                setInfo((prev) => ({ ...(prev || {}), unlocked: true }));
                setPayOpen(false);
            }
        } catch (err) {
            setError(err && err.message ? err.message : 'could not open the payment page');
        } finally {
            setBusy(false);
            setMode('');
            setPayPlan('');
        }
    };

    return (
        <div
            className="accountMenu bookMenu"
            role="dialog"
            aria-label={canBind ? 'Keepsake book' : 'Filter bottles'}
        >
            <span className="amCord" aria-hidden="true" />

            {rows === null && (
                <div className="amItem bookNote">
                    <span className="amText">Reading your bottles<span className="amSub">one moment…</span></span>
                </div>
            )}

            {rows !== null && types.length === 0 && (
                <div className="amItem bookNote">
                    <span className="amText">
                        Nothing to bind yet
                        <span className="amSub">{error || 'throw a bottle first'}</span>
                    </span>
                </div>
            )}

            {types.map((t) => (
                <label key={t.type} className="amItem bookCheck">
                    <input
                        type="checkbox"
                        checked={!!picked[t.type]}
                        onChange={() => toggle(t.type)}
                        aria-label={`Show ${t.label}`}
                    />
                    <span className="bookBox" aria-hidden="true" />
                    <span className="amText">
                        {t.label}
                        <span className="amSub">{plural(t.count, 'bottle')}</span>
                    </span>
                </label>
            ))}

            {/* Locked: one gold card opens the two-door payment sheet. The free
                preview and the finished example now live only inside that sheet,
                so they are not offered twice. The price is on the card, so the
                click is never a surprise. */}
            {rows !== null && types.length > 0 && canBind && info && !info.unlocked && (
                <>
                    <button
                        type="button"
                        className="amItem bookGo"
                        onClick={() => setPayOpen(true)}
                    >
                        <span className="bookGoIco" aria-hidden="true">↓</span>
                        <span className="amText">
                            Download the book
                            <span className={'amSub' + (error ? ' isError' : '')}>
                                {error || `${info.label} · or subscribe`}
                            </span>
                        </span>
                    </button>
                </>
            )}

            {rows !== null && types.length > 0 && canBind && info && info.unlocked && (
                <button
                    type="button"
                    className="amItem bookGo"
                    onClick={handleDownload}
                    disabled={busy || !selected.length}
                >
                    <span className="bookGoIco" aria-hidden="true">
                        {busy ? <span className="bookGoRing" /> : '↓'}
                    </span>
                    <span className="amText">
                        {error ? 'Not bound' : busy ? 'Binding' : 'Download book'}
                        <span className={'amSub' + (error ? ' isError' : '')}>
                            {error
                                ? error
                                : busy
                                    ? (stage || 'binding') + '…'
                                    : selected.length
                                        ? plural(selected.length, 'bottle')
                                        : 'pick at least one'}
                        </span>
                    </span>
                </button>
            )}
            {payOpen && info && (
                <BookPaywall
                    plans={info.plans || []}
                    onPick={handleUnlock}
                    onPreview={() => { setPayOpen(false); handlePreview(); }}
                    onExample={info.example}
                    busyPlan={mode === 'buy' ? payPlan : ''}
                    error={error}
                    payments={!!info.payments}
                    sandbox={!!info.sandbox}
                    methods={info.methods || null}
                    onClose={() => setPayOpen(false)}
                />
            )}
        </div>
    );
};

export default BookMenu;
