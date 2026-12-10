/* Sign-up form fix — behaviour only, and only inside the sign-up form.
 *
 *   - heading typo: "Creat a New Account" -> "Create an Account"
 *   - a field's rule list appears when that field has text, and hides again
 *     when it is cleared
 *
 * The username rows themselves (5–16 characters · starts with a letter ·
 * only letters, numbers, - _ @) are rendered by the app: the bundle served on
 * this page carries the same three predicates the server enforces, so the
 * ticks and the server can never disagree. This file only decides WHEN the
 * rows are visible.
 *
 * Nothing outside .SignUp is read or written. If the sign-up form is not on
 * the page, the code does nothing.
 */
(function () {
  'use strict';
  if (window.__ssSignupFixLoaded === 4) return;
  window.__ssSignupFixLoaded = 4;

  var HEADING = 'Create an Account';
  var TYPO = 'Creat a New Account';
  var current = null;

  function fixHeading(su) {
    var h1 = su.querySelector('.header h1') || su.querySelector('h1');
    if (h1 && h1.textContent.trim() === TYPO) h1.textContent = HEADING;
  }

  function sync(su) {
    var name = su.querySelector('input[name="UserName"]');
    var pass = su.querySelector('input[name="Password"]');
    if (name) su.classList.toggle('ll-name-typed', name.value.length > 0);
    if (pass) su.classList.toggle('ll-pass-typed', pass.value.length > 0);
  }

  function bind(su) {
    if (su.__llBound) return;
    su.__llBound = true;
    var name = su.querySelector('input[name="UserName"]');
    var pass = su.querySelector('input[name="Password"]');
    ['input', 'change', 'keyup', 'blur'].forEach(function (ev) {
      if (name) name.addEventListener(ev, function () { sync(su); }, true);
      if (pass) pass.addEventListener(ev, function () { sync(su); }, true);
    });
  }

  function tick() {
    var su = document.querySelector('.authModal .SignUp') || document.querySelector('.SignUp');
    if (!su || !document.contains(su)) { current = null; return; }
    current = su;
    fixHeading(su);
    bind(su);
    sync(su);
  }

  function start() {
    tick();
    new MutationObserver(tick).observe(document.documentElement, { childList: true, subtree: true });
    /* React restores the static heading on some renders; keep it fixed. */
    setInterval(function () { if (current && document.contains(current)) fixHeading(current); }, 800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
