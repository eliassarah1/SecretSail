import React from "react";
import { Link } from "react-router-dom";
import "./legal.css";

/**
 * The two pages a public service needs before strangers hand it anything:
 * a Privacy Policy and Terms of Use. Both are deliberately short and written
 * in plain language, because the point is that a normal visitor can actually
 * read them before choosing to trust the site with a secret.
 *
 * The privacy text describes what the code genuinely does, not boilerplate:
 * messages are AES-256-GCM encrypted at rest, the sender is never named to the
 * recipient, and city is captured for delivery only. If the code changes, this
 * file must change with it.
 */

const Shell = ({ title, children }) => (
  <div className="legal-page">
    <div className="legal-card">
      <h1>{title}</h1>
      {children}
      <p className="legal-back">
        <Link to="/LogInAndSignUp">{"\u2190"} Back</Link>
      </p>
    </div>
  </div>
);

export const PrivacyPage = () => (
  <Shell title="Privacy Policy">
    <p className="legal-updated">Last updated: 30 October 2026</p>

    <h2>What SecretSail is</h2>
    <p>
      A place to write something down and let it go, and to receive things other
      people let go of. You never choose who receives your message, and the
      person who receives it is never told who wrote it.
    </p>

    <h2>What we store about you</h2>
    <p>If you make an account, we store:</p>
    <ul>
      <li>the username and email you gave us</li>
      <li>your password, stored only as a salted scrypt hash — we cannot read it</li>
      <li>
        an approximate city and country, used to decide which shore a bottle
        washes up on
      </li>
      <li>a record of which bottles you have been given, so you are not handed the same one twice</li>
    </ul>

    <h2>What we store about your messages</h2>
    <p>
      Messages are encrypted at rest with AES-256-GCM. The sender is recorded in
      the database so the site can enforce its own rules, but the recipient is
      never shown who wrote a bottle they receive — the only attribution that
      reaches a reader is the city on the label.
    </p>

    <h2>What we never do</h2>
    <ul>
      <li>We never show a recipient who sent a message.</li>
      <li>We never ask for your real name.</li>
      <li>We do not sell data. There is no advertising or tracking network on this site.</li>
      <li>We never tell anyone whether a given email has an account here.</li>
    </ul>

    <h2>Who else sees your data</h2>
    <p>
      SecretSail is run by one person, not a company, but it does use a few
      outside services to work. These are the only ones that ever receive
      anything about you, and this is what each one gets:
    </p>
    <ul>
      <li>
        <strong>Cloudflare Turnstile</strong> — the bot check on the signup
        form. It receives your IP address and basic browser signals, and
        tells us only whether you passed. It is not an advertising service
        and does not track you across other sites.
      </li>
      <li>
        <strong>Google</strong> — only if you choose "sign in with Google".
        Google then sends us your name, email and profile picture, and knows
        you signed in here. If you use a username and password instead,
        Google never learns anything about your account.
      </li>
      <li>
        <strong>Stripe</strong> — only if you buy the printed or digital
        book. Your card and billing details go directly to Stripe and are
        handled entirely by Stripe; they never reach our server and we never
        see your card number.
      </li>
      <li>
        <strong>Our email delivery provider</strong> — Brevo, Resend or
        MailerSend, whichever is in use. It receives your email address and
        the message we send you (for example a password reset code), solely
        to deliver it.
      </li>
    </ul>
    <p>
      None of these services are given your bottles. The text of a bottle is
      never sent to any of them. We do not sell data and there is no
      advertising or tracking network on this site.
    </p>

    <h2>Your choices</h2>
    <p>
      You can delete a bottle you wrote, and you can remove a bottle you received.
      A message nobody has read expires and is deleted from the database; a
      message someone has read stays with them.
    </p>
    <p>
      You can delete your account yourself, from the profile page, without
      asking anyone. Deleting it removes your profile, your email, your password
      and your login, and frees your username and email for reuse. Bottles you
      already sent that someone has received stay readable to them — the words
      are theirs now — but the record no longer points at you. Bottles nobody has
      received yet are deleted with your account. This cannot be undone.
    </p>

    <h2>Cookies and local storage</h2>
    <p>
      We use your browser's local storage for one thing: keeping you signed in.
      There are no third-party advertising or analytics cookies.
    </p>

    <h2>Contact</h2>
    <p>
      Questions about this policy can be sent to the site operator. You do not
      need to contact anyone to delete your account or its data — the control is
      on the profile page.
    </p>
  </Shell>
);

export const TermsPage = () => (
  <Shell title="Terms of Use">
    <p className="legal-updated">Last updated: 18 October 2026</p>

    <h2>The honest summary</h2>
    <p>
      This site exists so people can say something they could not say out loud.
      It is not a messaging service, it is not private in the way a letter is,
      and the person on the other end is a stranger.
    </p>

    <h2>Do not send money</h2>
    <p>
      <strong>
        Anything you receive may be false, a lie, or a scam. Never send money,
        bank details, passwords or personal information to anyone you meet here.
      </strong>{" "}
      There is no way to verify who wrote a message, and that is by design.
    </p>

    <h2>What you may not do</h2>
    <ul>
      <li>threaten, harass or target a real person</li>
      <li>post content that is illegal where you live</li>
      <li>share someone else's private information without consent</li>
      <li>use the site to defraud anyone</li>
    </ul>

    <h2>Your content</h2>
    <p>
      You keep what you write. By sending a bottle you allow the site to store
      and deliver it as described in the Privacy Policy. Do not write anything
      you would be harmed by a stranger reading — that is what this site does.
    </p>

    <h2>No warranty</h2>
    <p>
      The service is provided as-is, with no guarantee of availability. Messages
      can be lost. Accounts can be lost. This is a small independent project, not
      a company with a support desk.
    </p>

    <h2>Ending your use</h2>
    <p>
      You may stop using the site at any time and ask for your account to be
      deleted. We may remove content or accounts that break these terms.
    </p>
  </Shell>
);
