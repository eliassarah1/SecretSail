import React, { useState } from 'react';
import ReactDOM from 'react-dom';
import './bookPaywall.css';

/**
 * The two doors to the keepsake book.
 *
 * One payment buys this book; a subscription binds every book the sailor makes
 * from now on. Both land on the same Stripe page — the card, Apple Pay and
 * Google Pay choice lives there, which is the only place it can live without
 * this app ever touching a card number.
 *
 * It is drawn as two tear-off tickets rather than a pricing table: the book is
 * a paper object, and a logbook does not have a "Most popular" badge.
 */
const WHAT = [
  'every sheet of your book',
  'the voyage chart on each page',
  'a file you keep, forever',
];

/* Portalled to <body>: the header has its own stacking and blur, and a fixed
 * overlay rendered inside it would be trapped by that context. */
const BookPaywall = ({ plans = [], onPick, onPreview, onExample, busyPlan, error, onClose, payments = true, sandbox = false, methods = null }) => {
    /* Card and SOL are two different doors: Stripe owns the card one (it is the
     * only place a card number may ever be typed), this app owns the wallet one.
     * While only one is installed the choice is made for the sailor; with both
     * live it has to be asked, or the second door silently disappears. */
    const both = !!(methods && methods.card && methods.sol);
    const [way, setWay] = useState(methods && methods.card ? 'card' : 'sol');
    const pick = (id) => onPick(id, both ? way : undefined);

    return ReactDOM.createPortal(
    <div className="payScrim" onClick={onClose} role="presentation">
        <div
            className="paySheet"
            role="dialog"
            aria-modal="true"
            aria-label="Take the book"
            onClick={(e) => e.stopPropagation()}
        >
            <button type="button" className="payClose" onClick={onClose} aria-label="Close">&times;</button>

            <p className="payKicker">THE KEEPSAKE BOOK</p>
            <h2 className="payTitle">Take the book</h2>
            <p className="payNote">Your words are already yours. This is the binding.</p>

            {sandbox && (
                <p className="paySandbox">
                    <b>Test voyage.</b> The card desk is open but no key is installed yet, so nothing
                    is charged — you can walk the whole way through and keep the book.
                </p>
            )}

            {!payments && (
                <p className="payClosed">
                    The card desk is being wired up — the doors open the moment the payment key is in.
                    The free preview already works.
                </p>
            )}

            {/* Two doors, both open: card (Stripe) or a wallet (SOL). Asked here
                because the tickets pay through whichever one is chosen. */}
            {both ? (
                <div className="payWays" role="radiogroup" aria-label="How to pay">
                    <button
                        type="button"
                        role="radio"
                        aria-checked={way === 'card'}
                        className={'payWay' + (way === 'card' ? ' isOn' : '')}
                        onClick={() => setWay('card')}
                    >
                        <span className="payWayName">Card</span>
                        <span className="payWaySub">Apple Pay · Google Pay</span>
                    </button>
                    <button
                        type="button"
                        role="radio"
                        aria-checked={way === 'sol'}
                        className={'payWay' + (way === 'sol' ? ' isOn' : '')}
                        onClick={() => setWay('sol')}
                    >
                        <span className="payWayName">SOL</span>
                        <span className="payWaySub">from your wallet</span>
                    </button>
                </div>
            ) : null}

            <div className="payTickets">
                {plans.map((pl, i) => (
                    <div className={`payTicket ${pl.id === 'monthly' ? 'isKeeper' : ''}`} key={pl.id}>
                        <span className="payStub" aria-hidden="true">
                            {pl.id === 'monthly' ? 'KEEPER' : 'ONE VOYAGE'}
                        </span>
                        <span className="payTicketNo">No. {String(i + 1).padStart(2, '0')}</span>

                        <div className="payPrice">{pl.label}</div>
                        <p className="payBlurb">{pl.blurb}</p>

                        <ul className="payWhat">
                            {WHAT.map((w) => <li key={w}>{w}</li>)}
                            {pl.id === 'monthly' && <li>every book you throw after this one</li>}
                        </ul>

                        <button
                            type="button"
                            className="payGo"
                            onClick={() => pick(pl.id)}
                            disabled={!!busyPlan || !payments}
                        >
                            {busyPlan === pl.id ? <span className="payRing" /> : null}
                            {busyPlan === pl.id ? 'Opening…' : 'Choose'}
                        </button>
                    </div>
                ))}
            </div>

            {error ? <p className="payError">{error}</p> : null}

            <div className="payAlt">
                <button type="button" className="payLink" onClick={onPreview}>Preview it free first</button>
                {onExample ? (
                    <a className="payLink" href={onExample} target="_blank" rel="noopener noreferrer">
                        See a finished example
                    </a>
                ) : null}
            </div>
            <p className="payFine">
                {sandbox
                    ? 'Test desk · no card is charged · Apple Pay and Google Pay open on a live key'
                    : methods && methods.sol && !methods.card
                        ? 'Pay in SOL — straight to the wallet, checked on chain. The card desk opens once its Stripe secret key is installed.'
                        : methods && methods.card && methods.sol
                            ? 'Card, Apple Pay, Google Pay — or SOL. Cancel a subscription any time.'
                            : 'Card, Apple Pay and Google Pay. Cancel a subscription any time.'}
            </p>
        </div>
    </div>,
    document.body
    );
};

export default BookPaywall;
