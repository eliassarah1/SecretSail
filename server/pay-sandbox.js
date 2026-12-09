/**
 * The pay desk — a real page, served by this server, one full-page load, with
 * one or two ways to pay listed on it.
 *
 *   SOL     — live whenever a wallet address is configured. Real money, straight
 *             to the seller's wallet, confirmed by asking the chain. No card
 *             network and no processor ever sees it.
 *   Card    — Stripe's hosted page. Needs STRIPE_SECRET_KEY on the server; the
 *             publishable key cannot create a charge, so without the secret key
 *             this panel is present but closed, and says so instead of failing.
 *
 * The rehearsal panel only appears if BOOK_SANDBOX=1 is set on purpose, and it
 * is stamped TEST VOYAGE in two places when it does.
 */

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const money = (amount, currency) => {
  const v = (Number(amount) || 0) / 100;
  const sym = currency === 'eur' ? '€' : currency === 'usd' ? '$' : currency === 'gbp' ? '£' : '';
  return sym + v.toFixed(2);
};

const page = ({ sid, plan, amount, currency, origin, sol, sandbox }) => {
  const price = money(amount, currency);
  const recurring = plan.mode === 'subscription';
  const title = plan.title || 'SecretSail — the keepsake book';
  const blurb = plan.blurb || '';
  const back = origin + '/Sea?book=cancelled';
  const ok = origin + '/Sea?book=paid&session_id=' + encodeURIComponent(sid);
  /* A subscription cannot auto-renew from a plain SOL transfer, so say what it
   * actually is: one month, renewed by hand. Overpromising here would be the
   * same mistake as selling a book that never unlocks. */
  const perLabel = recurring ? (sol ? 'one month · renew by hand' : 'every month') : 'one payment';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="theme-color" content="#0a2c42"/>
<meta name="robots" content="noindex,nofollow"/>
<title>${esc(price)} · the pay desk — SecretSail</title>
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png"/>
<link href="https://fonts.googleapis.com/css2?family=EB+Garamond:ital,wght@0,400;0,500&family=Playfair+Display:wght@500;600&display=swap" rel="stylesheet"/>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;min-height:100%}
  body{
    background:radial-gradient(120% 80% at 50% -10%, #17547a 0%, #0a2c42 45%, #05161f 100%);
    color:#f4ecd8;font-family:"EB Garamond",Georgia,serif;-webkit-font-smoothing:antialiased;
    display:flex;align-items:flex-start;justify-content:center;padding:26px 14px 40px;
  }
  .wrap{width:100%;max-width:430px}
  .brand{display:flex;align-items:center;gap:10px;justify-content:center;margin:2px 0 18px;opacity:.92}
  .brand span{font-family:"Playfair Display",Georgia,serif;font-size:17px;letter-spacing:.14em;text-transform:uppercase}
  .sheet{position:relative;background:linear-gradient(180deg,#f6ecd6 0%,#f1e3c8 100%);color:#2a2317;
    border-radius:14px;padding:22px 20px 24px;box-shadow:0 26px 60px rgba(2,14,22,.55),0 1px 0 rgba(255,255,255,.6) inset}
  .test{display:flex;align-items:center;gap:8px;justify-content:center;margin:-22px -20px 16px;padding:8px 12px;
    background:repeating-linear-gradient(135deg,#e8c96a,#e8c96a 8px,#d9b855 8px,#d9b855 16px);
    color:#3a2c06;font-family:"Playfair Display",Georgia,serif;font-size:11.5px;letter-spacing:.16em;
    text-transform:uppercase;font-weight:600}
  .kicker{margin:0 0 4px;font-size:11px;letter-spacing:.22em;text-transform:uppercase;color:#8a7550}
  h1{font-family:"Playfair Display",Georgia,serif;font-weight:600;font-size:23px;line-height:1.2;margin:0 0 6px}
  .blurb{margin:0 0 16px;font-size:14.5px;color:#5c4f39;font-style:italic}
  .order{display:flex;align-items:baseline;justify-content:space-between;gap:12px;
    border-top:1px solid rgba(120,95,55,.28);border-bottom:1px solid rgba(120,95,55,.28);padding:12px 0;margin:0 0 16px}
  .order .what{font-size:15px}
  .order .price{font-family:"Playfair Display",Georgia,serif;font-size:22px;white-space:nowrap}
  .order .per{display:block;font-size:11.5px;color:#7b6a4c;letter-spacing:.06em;text-align:right}
  .panel{border:1px solid rgba(120,95,55,.3);border-radius:11px;padding:14px;margin:0 0 12px;background:rgba(255,252,244,.55)}
  .panelHead{display:flex;align-items:center;gap:8px;margin:0 0 10px}
  .panelHead b{font-family:"Playfair Display",Georgia,serif;font-size:15px;letter-spacing:.02em}
  .tag{margin-left:auto;font-size:10px;letter-spacing:.14em;text-transform:uppercase;padding:3px 7px;border-radius:999px;
    background:#123f5c;color:#e9f6ff}
  .tag.off{background:rgba(90,75,50,.12);color:#7b6a4c}
  .solRow{display:flex;gap:14px;align-items:flex-start}
  .qr{width:132px;height:132px;flex:0 0 132px;background:#fff;border-radius:8px;padding:6px;box-shadow:0 4px 12px rgba(40,30,12,.18)}
  .qr svg{display:block;width:100%;height:100%}
  .solInfo{flex:1;min-width:0}
  .amt{font-family:"Playfair Display",Georgia,serif;font-size:20px;line-height:1.1}
  .amt span{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#7b6a4c;display:block;margin-top:2px;font-family:"EB Garamond",Georgia,serif}
  .addr{display:block;width:100%;margin:8px 0 0;padding:7px 8px;border:1px dashed rgba(120,95,55,.45);border-radius:7px;
    background:rgba(255,255,255,.6);font-family:ui-monospace,monospace;font-size:10.5px;line-height:1.45;
    color:#3d3322;word-break:break-all;text-align:left;cursor:pointer}
  .hint{margin:8px 0 0;font-size:11.5px;line-height:1.45;color:#7b6a4c}
  .open{display:block;text-align:center;text-decoration:none;margin:10px 0 0;padding:11px;border-radius:9px;
    background:linear-gradient(180deg,#7a4a26,#5a3317);color:#f7e7c7;font-family:"Playfair Display",Georgia,serif;font-size:14.5px}
  .check{width:100%;margin:9px 0 0;padding:12px;border:0;border-radius:9px;cursor:pointer;
    background:linear-gradient(180deg,#2f7c9e,#1d5f7c);color:#fff;font-family:"Playfair Display",Georgia,serif;font-size:15.5px}
  .check[disabled]{opacity:.65;cursor:progress}
  .copy{width:100%;margin:7px 0 0;padding:9px;border:1px solid rgba(120,95,55,.42);border-radius:8px;cursor:pointer;
    background:rgba(255,255,255,.72);color:#3d3322;font-family:"EB Garamond",Georgia,serif;font-size:13.5px}
  .copy:active{transform:translateY(1px)}
  .hashBox{margin:12px 0 0;padding:12px 0 0;border-top:1px dashed rgba(120,95,55,.35)}
  .hashBox label{margin-bottom:6px}
  .hashBox input{font-size:12px;letter-spacing:.02em}
  .hashBox .copy{background:linear-gradient(180deg,#f7f0dd,#efe3c6);font-weight:600}
  .status{margin:9px 0 0;font-size:12.5px;line-height:1.5;color:#5c4f39;text-align:center;min-height:1.2em}
  .status.good{color:#1d6b4a;font-weight:600}
  .status.bad{color:#a3321f}
  .fine{margin:12px 0 0;font-size:11.5px;line-height:1.5;color:#7b6a4c;text-align:center}
  .back{display:block;margin:16px auto 0;text-align:center;font-size:13.5px;color:#eaf7ff;text-decoration:none;opacity:.95}
  .back:hover{opacity:1;text-decoration:underline}
  label{display:block;font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:#7b6a4c;margin:0 0 5px}
  input{width:100%;border:1px solid rgba(120,95,55,.38);background:rgba(255,252,244,.92);border-radius:8px;
    padding:11px 12px;font-family:ui-monospace,monospace;font-size:14.5px;color:#2a2317;margin:0 0 12px}
  .row{display:flex;gap:9px}.row>div{flex:1}
  .closed{margin:0;font-size:13px;line-height:1.5;color:#6b5c44}
  .closed code{font-family:ui-monospace,monospace;font-size:12px;background:rgba(120,95,55,.12);padding:1px 5px;border-radius:4px}
</style>
</head>
<body>
  <div class="wrap">
    <div class="brand"><span>Secret&nbsp;Sailor</span></div>

    <div class="sheet">
      ${sandbox ? '<div class="test">Test voyage · no money moves</div>' : ''}

      <p class="kicker">The pay desk</p>
      <h1>${esc(title)}</h1>
      <p class="blurb">${esc(blurb)}</p>

      <div class="order">
        <span class="what">${recurring ? 'Keeper of the log' : 'One voyage'}</span>
        <span class="price">${esc(price)}<span class="per">${perLabel}</span></span>
      </div>

      ${sol ? `
      <div class="panel">
        <div class="panelHead"><b>Pay in SOL</b><span class="tag">Open</span></div>
        <div class="solRow">
          <div class="qr">${sol.qr}</div>
          <div class="solInfo">
            <div class="amt">${esc(sol.display)} SOL<span>≈ ${esc(price)} at €${sol.eur.toFixed(2)}/SOL</span></div>
            <span class="addr" id="addr">${esc(sol.address)}</span>
            <button type="button" class="copy" id="copy">Copy address</button>
          </div>
        </div>
        <a class="open" href="${esc(sol.uri)}">Open in my wallet</a>
        <button type="button" class="check" id="check">I have sent it — check the water</button>
        <p class="status" id="status">Waiting for the transfer…</p>
        <p class="hint">Send exactly ${esc(sol.display)} SOL. Scan the code with Phantom, or tap “Open in my wallet” on this device — the amount must match, the rate moves.</p>

        <div class="hashBox">
          <label for="hash">Already paid? Paste the transaction hash</label>
          <input id="hash" autocomplete="off" spellcheck="false" placeholder="Transaction hash — 88 characters" />
          <button type="button" class="copy" id="confirm">Confirm this payment</button>
        </div>
      </div>` : ''}

      ${sol ? '' : `
      <div class="panel">
        <div class="panelHead"><b>Card</b><span class="tag off">Closed</span></div>
        <p class="closed">
          This desk only takes SOL. Choose Card on the book sheet to pay by card.
        </p>
      </div>`}

      <p class="fine">
        ${sol ? 'Sent from an exchange instead? It still clears, as long as at least this much lands in the wallet within two hours.' : 'Nothing on this desk can take a payment yet.'}
      </p>
      <a class="back" href="${esc(back)}">Leave the desk</a>
    </div>
  </div>

<script>
(function(){
  var SID = ${JSON.stringify(sid)};
  var OK = ${JSON.stringify(ok)};
  var btn = document.getElementById('check');
  var st = document.getElementById('status');
  var addr = document.getElementById('addr');
  var copyBtn = document.getElementById('copy');
  var hashInput = document.getElementById('hash');
  var confirmBtn = document.getElementById('confirm');
  var paying = false;

  function say(text, cls) { st.textContent = text; st.className = 'status' + (cls ? ' ' + cls : ''); }

  function token(){
    try { return localStorage.getItem('secretsail.token') || ''; } catch(e){ return ''; }
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', function(){
      var t = addr ? addr.textContent.trim() : '';
      var done = function(){ copyBtn.textContent = 'Copied ✓'; say('Address copied — paste it into your wallet.', 'good');
        setTimeout(function(){ copyBtn.textContent = 'Copy address'; }, 2200); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t).then(done).catch(function(){ fallback(t, done); });
      } else { fallback(t, done); }
    });
  }

  function fallback(text, done){
    var ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly',''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch(e){ say('Select the address and copy it by hand.', 'bad'); }
    document.body.removeChild(ta);
  }

  async function ask(signature, manual){
    if (paying) return;
    paying = true;
    var pressed = signature ? confirmBtn : btn;
    if (pressed) pressed.disabled = true;
    if (manual && !signature) say('Asking the chain…');
    if (manual && signature) say('Checking that hash…');
    try {
      var payload = { sid: SID };
      if (signature) payload.signature = signature;
      var r = await fetch('/api/book/sol/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token() },
        body: JSON.stringify(payload)
      });
      var data = await r.json().catch(function(){ return {}; });
      if (!r.ok) throw new Error(data.error || 'the chain could not be read');
      if (data.paid) {
        say('Paid. Opening your book…', 'good');
        window.location.href = data.redirect || OK;
        return;
      }
      if (signature) {
        say(data.message || 'That hash does not show a payment to this wallet yet.', 'bad');
        return;
      }
      if (manual) say(data.degraded
        ? 'The chain is busy — still trying, nothing is lost.'
        : 'Nothing in the wallet yet. Send the exact amount, then check again.');
    } catch (e) {
      if (manual) say(e.message || 'could not reach the chain', 'bad');
    } finally {
      paying = false;
      if (pressed) pressed.disabled = false;
    }
  }

  if (btn) btn.addEventListener('click', function(){ ask('', true); });
  if (confirmBtn) confirmBtn.addEventListener('click', function(){
    var v = (hashInput && hashInput.value || '').trim();
    if (!v) { say('Paste the transaction hash first.', 'bad'); return; }
    ask(v, true);
  });
  if (hashInput) hashInput.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); confirmBtn.click(); } });
  if (btn) {
    setInterval(function(){ ask('', false); }, 7000);
    setTimeout(function(){ ask('', false); }, 2500);
  }
})();
</script>
</body>
</html>`;
};

module.exports = { page };
