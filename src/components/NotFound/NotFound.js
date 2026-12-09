import React from 'react';
import { Link } from 'react-router-dom';

/* A wrong URL used to render nothing at all: no route matched, <Routes> had no
   fallback, so the visitor got an empty white page with no way back. This is
   the missing page — same sea, same type, one line of explanation and two
   doors. Styles are inline on purpose: the page must look right even when it
   is reached before any other component's CSS has mounted. */
export default function NotFound() {
  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        boxSizing: 'border-box',
        background: 'linear-gradient(160deg, #D1E5F0 0%, #F6F6F6 45%, #c3dced 100%)',
        fontFamily: "'EB Garamond', Georgia, serif",
        color: '#0d3b5c',
        textAlign: 'center',
      }}
    >
      <div
        style={{
          maxWidth: '520px',
          padding: '40px 28px 34px',
          borderRadius: '14px',
          background: 'rgba(255, 255, 255, 0.72)',
          border: '1px solid rgba(13, 59, 92, 0.16)',
          boxShadow: '0 18px 44px rgba(13, 59, 92, 0.12)',
        }}
      >
        <div
          aria-hidden="true"
          style={{
            fontFamily: "'MedievalSharp', cursive",
            fontSize: '15px',
            letterSpacing: '0.28em',
            textTransform: 'uppercase',
            color: '#5c7f96',
            marginBottom: '14px',
          }}
        >
          404
        </div>

        <h1
          style={{
            margin: '0 0 10px',
            fontFamily: "'Playfair Display', Georgia, serif",
            fontSize: '34px',
            lineHeight: 1.2,
            fontWeight: 500,
            fontStyle: 'italic',
          }}
        >
          Lost at sea.
        </h1>

        <p style={{ margin: '0 0 26px', fontSize: '17px', lineHeight: 1.55, color: '#41586a' }}>
          There is no page at this address. The bottle may have drifted, or the
          link was mistyped.
        </p>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px',
            justifyContent: 'center',
          }}
        >
          <Link
            to="/Sea"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: '44px',
              padding: '0 22px',
              borderRadius: '999px',
              background: '#0d3b5c',
              color: '#ffffff',
              textDecoration: 'none',
              fontSize: '15px',
              letterSpacing: '0.04em',
            }}
          >
            Back to the sea
          </Link>
          <Link
            to="/LogInAndSignUp"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: '44px',
              padding: '0 22px',
              borderRadius: '999px',
              border: '1px solid rgba(13, 59, 92, 0.35)',
              color: '#0d3b5c',
              textDecoration: 'none',
              fontSize: '15px',
              letterSpacing: '0.04em',
            }}
          >
            Open SecretSail
          </Link>
        </div>
      </div>
    </main>
  );
}
