import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Landscape } from './Landscape';

// Decorative clouds; the public login background never reads feedback data.
const clouds = [
  { top: '3%', width: '280px', duration: '68s', delay: '-16s', resting: '78%' },
  { top: '20%', width: '180px', duration: '91s', delay: '-68s', resting: '9%' },
  { top: '33%', width: '290px', duration: '78s', delay: '-7s', resting: '90%' },
  { top: '53%', width: '150px', duration: '103s', delay: '-42s', resting: '13%' },
  { top: '69%', width: '270px', duration: '84s', delay: '-18s', resting: '85%' },
  { top: '7%', width: '160px', duration: '96s', delay: '-73s', resting: '17%' },
  { top: '39%', width: '260px', duration: '73s', delay: '-61s', resting: '9%' },
  { top: '82%', width: '190px', duration: '110s', delay: '-48s', resting: '64%' },
];

export function LoginBackdrop() {
  const scene = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);

  useEffect(() => {
    let onScreen = true;
    const update = () => setVisible(onScreen && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      update();
    });
    if (scene.current) observer.observe(scene.current);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  return (
    <>
      <div ref={scene} className="login-scene" aria-hidden="true" data-paused={paused || !visible}>
        <Landscape />
        {clouds.map((cloud, index) => (
          <div
            key={index}
            className="login-cloud"
            style={
              {
                '--cloud-top': cloud.top,
                '--cloud-width': cloud.width,
                '--cloud-duration': cloud.duration,
                '--cloud-delay': cloud.delay,
                '--cloud-resting': cloud.resting,
              } as CSSProperties
            }
          >
            <svg viewBox="0 0 300 140" focusable="false">
              <path d="M57 125C28 125 12 110 12 89C12 69 28 53 50 53C54 27 73 12 98 12C122 12 140 26 146 45C154 39 165 36 178 36C201 36 219 50 224 69C229 66 236 65 242 65C267 65 287 77 287 96C287 115 272 125 247 125Z" />
            </svg>
          </div>
        ))}
      </div>
      <button
        className="login-motion-toggle"
        type="button"
        aria-pressed={paused}
        onClick={() => setPaused((value) => !value)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          {paused ? <path d="M5 3L12 8L5 13Z" /> : <path d="M5 3V13M11 3V13" />}
        </svg>
        {paused ? '继续云朵' : '暂停云朵'}
      </button>
    </>
  );
}
