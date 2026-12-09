import React, { useEffect, useState } from 'react';
import { isSoundOn, subscribeSound, toggleSound } from '../../backgroundVideo';
import './musicButton.css';

/**
 * The music button.
 *
 * The background clips already carry their own soundtrack, and the engine in
 * src/backgroundVideo.js already knows how to start it inside a user gesture
 * (browsers refuse unprompted sound) and how to remember the choice. This
 * button is the public-page control for that engine — until now the only
 * speaker lived in the signed-in header, so an anonymous visitor had no way to
 * turn the sound on at all.
 *
 * It reads its state from the engine's real <video>.muted value (subscribed,
 * not copied), so the icon can never show "on" while the page is silent —
 * the exact drift that made the old header button behave backwards.
 */
const MusicButton = ({ className = '' }) => {
  const [on, setOn] = useState(isSoundOn());

  useEffect(() => subscribeSound(setOn), []);

  return (
    <button
      type="button"
      className={`musicBtn ${on ? 'isOn' : 'isOff'} ${className}`.trim()}
      onClick={() => toggleSound()}
      title={on ? 'Music on — tap to mute' : 'Music off — tap to play'}
      aria-label={on ? 'Music on — tap to mute' : 'Music off — tap to play'}
      aria-pressed={on}
    >
      <span className="musicWave" aria-hidden="true">
        <i /><i /><i />
      </span>
      <span className="musicLabel">{on ? 'Music on' : 'Music off'}</span>
    </button>
  );
};

export default MusicButton;
