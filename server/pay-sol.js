/**
 * Paying in SOL, straight to the seller's own wallet.
 *
 * No processor, no account, no fees taken by a middleman: the buyer sends SOL
 * to one address and this server asks the chain whether it arrived. Two checks
 * make that safe enough to unlock a €3.99 file:
 *
 *  1. The reference key. Every invoice mints a throwaway 32-byte public key and
 *     puts it in the payment URL (the Solana Pay spec). A wallet that honours
 *     the URL attaches it to the transfer, so the payment can be found without
 *     guessing: getSignaturesForAddress(reference) returns exactly the
 *     transactions that mention it.
 *  2. The balance delta. Rather than trusting an instruction layout, we compare
 *     the recipient's lamport balance before and after the transaction. Only a
 *     real, successful, confirmed transfer moves it.
 *
 * A payment from an exchange cannot carry a reference, so there is a fallback:
 * the recipient's own recent transactions are scanned for a transfer of at
 * least the asking amount, and a signature may only ever unlock one account.
 *
 * The public key is public by design. Nothing here needs a private key: this
 * server can watch the wallet, never spend from it.
 */

const QR = require('./qrcode');

const RPC = process.env.SOL_RPC || 'https://api.mainnet-beta.solana.com';
/* History must come from a node that actually indexes addresses. publicnode
 * answers getSignaturesForAddress with an empty list, which would read as "not
 * paid" for a payment that exists — a much worse failure than being slow. So
 * history has its own endpoint, retried, and never silently downgraded. */
const RPC_INDEXED = process.env.SOL_RPC_INDEXED || 'https://api.mainnet-beta.solana.com';
const ADDRESS = (process.env.SOL_ADDRESS || '').trim();
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const b58encode = (buf) => {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b === 0) out = '1' + out; else break; }
  return out;
};

let rpcId = 0;

async function rpcOnce(url, method, params) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
      signal: ctl.signal,
    });
    const j = await r.json().catch(() => ({}));
    if (j.error) {
      const e = new Error(method + ': ' + (j.error.message || 'rpc error'));
      e.rpc = true;
      throw e;
    }
    return j.result;
  } finally {
    clearTimeout(t);
  }
}

/** Read from the indexed node, retried. Throws with `degraded` set if it will
 *  not answer — the caller must then say "ask again" rather than "unpaid". */
async function rpcIndexed(method, params) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await rpcOnce(RPC_INDEXED, method, params);
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 250 + attempt * 350));
    }
  }
  const err = lastErr || new Error(method + ' failed');
  err.degraded = true;
  throw err;
}

/* One price read every ten minutes. CoinGecko needs no key for this endpoint;
 * if it is unreachable the caller falls back to the last known price, and a
 * quote is never silently re-priced mid-payment. */
let priceCache = { at: 0, eur: 0 };
async function solPriceEur() {
  if (priceCache.eur && Date.now() - priceCache.at < 10 * 60e3) return priceCache.eur;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=eur', {
      signal: ctl.signal,
      headers: { accept: 'application/json' },
    });
    const j = await r.json();
    const eur = Number(j && j.solana && j.solana.eur);
    if (eur > 0) { priceCache = { at: Date.now(), eur }; return eur; }
  } catch {
    /* fall through to the cached value */
  } finally {
    clearTimeout(t);
  }
  if (priceCache.eur) return priceCache.eur;
  const fixed = Number(process.env.SOL_EUR_FALLBACK || 0);
  if (fixed > 0) return fixed;
  throw new Error('the SOL price could not be read — try again in a minute');
}

/** A fresh throwaway reference key; it never needs to exist on chain. */
const newReference = () => {
  const crypto = require('crypto');
  return b58encode(crypto.randomBytes(32));
};

/** What a price in cents costs in lamports, rounded up so the seller is never
 *  short by a fraction of a cent. */
async function quote(amountCents) {
  const eur = await solPriceEur();
  const sol = (Number(amountCents) || 0) / 100 / eur;
  const lamports = Math.ceil(sol * 1e9);
  return {
    eur,
    sol: lamports / 1e9,
    lamports,
    display: (lamports / 1e9).toFixed(6).replace(/0+$/, '').replace(/\.$/, ''),
  };
}

const uri = ({ lamports, reference, label, message }) => {
  const p = new URLSearchParams();
  p.set('amount', String(lamports / 1e9));
  p.set('reference', reference);
  if (label) p.set('label', label);
  if (message) p.set('message', message);
  return 'solana:' + ADDRESS + '?' + p.toString();
};

/** SVG QR, inline — no external image host, no third-party request. */
function qrSvg(text, size = 200) {
  const q = QR(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const cell = size / n;
  let path = '';
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      if (q.isDark(y, x)) path += `M${(x * cell).toFixed(2)} ${(y * cell).toFixed(2)}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">`
    + `<rect width="${size}" height="${size}" fill="#fff"/>`
    + `<path d="${path}" fill="#0a2c42"/></svg>`;
}

const deltaFor = (tx, address) => {
  if (!tx || !tx.meta) return 0;
  const keys = ((tx.transaction && tx.transaction.message && tx.transaction.message.accountKeys) || [])
    .map((k) => (typeof k === 'string' ? k : (k && k.pubkey) || ''));
  const i = keys.indexOf(address);
  if (i < 0) return 0;
  const pre = tx.meta.preBalances || [];
  const post = tx.meta.postBalances || [];
  if (pre[i] == null || post[i] == null) return 0;
  return post[i] - pre[i];
};

/**
 * Has this invoice been paid?
 * Returns {paid, signature, lamports} — paid is false when nothing matches yet.
 */
async function verify({ reference, lamports, isSpent }) {
  if (!ADDRESS) throw new Error('no wallet address is configured');

  // A failed read is "keep waiting", never "paid" — and never a 500 either.
  const txAt = async (sig) => {
    try {
      return await rpcIndexed('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
    } catch {
      return null;
    }
  };

  // 1. the reference path: exact, instant, no guessing
  let sigs = [];
  try {
    sigs = await rpcIndexed('getSignaturesForAddress', [reference, { limit: 10 }]);
  } catch (e) {
    // Cannot tell "nothing arrived" from "cannot read" — say so, do not guess.
    if (e && e.degraded) return { paid: false, degraded: true };
    sigs = [];
  }
  for (const s of sigs || []) {
    if (s.err) continue;
    if (isSpent && isSpent(s.signature)) continue;
    const delta = deltaFor(await txAt(s.signature), ADDRESS);
    if (delta >= lamports) return { paid: true, signature: s.signature, lamports: delta };
  }

  // 2. the fallback: a plain transfer to the wallet, no reference attached.
  // Kept small — every signature costs an RPC read, and public endpoints
  // throttle long scans.
  try {
    const recent = await rpcIndexed('getSignaturesForAddress', [ADDRESS, { limit: 8 }]);
    const cutoff = Date.now() / 1000 - 2 * 3600; // two hours is long enough to pay
    for (const s of recent || []) {
      if (s.err || !s.blockTime || s.blockTime < cutoff) continue;
      if (isSpent && isSpent(s.signature)) continue;
      const delta = deltaFor(await txAt(s.signature), ADDRESS);
      if (delta >= lamports) return { paid: true, signature: s.signature, lamports: delta };
    }
  } catch (e) {
    /* an RPC hiccup must not read as "paid" */
    if (e && e.degraded) return { paid: false, degraded: true };
  }

  return { paid: false };
}


/**
 * Confirm by transaction hash — the path for anyone whose wallet or exchange
 * dropped the reference, and for the case where address indexing lags.
 * The hash is looked up on chain; the balance delta decides, not the claim.
 */
async function verifyBySignature({ signature, lamports, isSpent }) {
  if (!ADDRESS) throw new Error('no wallet address is configured');
  if (isSpent && isSpent(signature)) return { paid: false, used: true };
  let tx = null;
  try {
    tx = await rpcIndexed('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
  } catch (e) {
    if (e && e.degraded) return { paid: false, degraded: true };
    return { paid: false, notFound: true };
  }
  if (!tx) return { paid: false, notFound: true };
  if (tx.meta && tx.meta.err) return { paid: false, failed: true };
  const delta = deltaFor(tx, ADDRESS);
  if (delta >= lamports) return { paid: true, signature, lamports: delta };
  return { paid: false, short: true, lamports: delta };
}

module.exports = {
  ADDRESS, uri, quote, qrSvg, verify, verifyBySignature, newReference, solPriceEur, rpc: rpcIndexed,
};
