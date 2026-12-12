import { memo, useId } from 'react';

// Layered shorelines and reflections share a fixed seed so the composition never jumps on refresh.
function makeLake() {
  let seed = 73;
  const noise = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function ridge(heights: number[], base: number, roughness: number, trees = false) {
    const points: string[] = [];
    const step = 800 / (heights.length - 1);
    for (let x = 0; x < 800; x += 2) {
      const i = Math.floor(x / step);
      const y = Math.round(
        heights[i] +
          (heights[i + 1] - heights[i]) * (x / step - i) +
          roughness * (Math.sin(x / 16) * 3 + Math.sin(x / 8.6) * 2 + Math.sin(x / 4) + noise() * 3),
      );
      points.push(x + ',' + Math.min(base, y));
      if (trees && y < base - 6 && noise() < 0.82) {
        const h = Math.round(noise() * 18 + 5);
        points.push(x + 1 + ',' + (y - h), x + 3 + ',' + Math.min(base, y));
      }
    }
    return 'M0,' + base + 'L' + points.join(' ') + 'L800,' + base + 'Z';
  }
  const ridges = [
    ridge([492, 424, 458, 513, 486, 533, 535, 519, 540, 505, 480, 458, 462, 390, 410, 338, 377], 644, 1.6),
    ridge([389, 428, 454, 500, 520, 504, 553, 551, 577, 572, 552, 536, 523, 506, 484, 452, 420], 650, 1.2),
    ridge([487, 502, 541, 540, 567, 555, 576, 608, 587, 571, 541, 547, 510, 471, 434, 457, 398], 656, 1.4),
    ridge([448, 503, 526, 564, 590, 581, 611, 628, 661, 675, 680, 680, 680, 680, 680, 680, 680], 661, 1.2, true),
    ridge([692, 692, 692, 692, 692, 692, 692, 692, 688, 656, 641, 620, 616, 581, 555, 538, 492], 675, 1, true),
    ridge([553, 577, 608, 622, 672, 681, 695, 714, 730, 730, 730, 730, 730, 730, 730, 730, 730], 691, 1, true),
  ];
  const glints = Array.from({ length: 310 }, (_, i) => {
    const y = noise() * 224;
    const x = i % 3 ? noise() * 800 : 492 + (noise() - 0.5) * (30 + y);
    const w = (noise() * 40 + 1) * (0.3 + y / 200);
    return (
      <path
        key={i}
        d={`M${Math.round(x - w / 2)} ${Math.round(y + 659)}h${w.toFixed(1)}`}
        stroke={i % 3 ? '#a9e4d8' : '#ffe7ad'}
        opacity={(i % 3 ? 0.28 : 0.85) * (1 - y / 255) * noise()}
        strokeWidth={0.6 + noise() * 1.6}
      />
    );
  });
  const stars = Array.from({ length: 110 }, (_, i) => (
    <circle key={i} cx={noise() * 800} cy={noise() * 440} r={noise() * 1.3} fill="#fff9ce" opacity={noise() * 0.75} />
  ));
  return { ridges, glints, stars };
}
const lake = makeLake();

export const Landscape = memo(function Landscape({ small = false }: { small?: boolean }) {
  const id = useId().replace(/:/g, '');
  const ref = (name: string) => 'url(#' + id + name + ')';
  return (
    <svg
      aria-hidden="true"
      className="lake"
      viewBox={small ? '80 305 670 550' : '0 0 800 900'}
      preserveAspectRatio={small ? 'none' : 'xMidYMax slice'}
    >
      <defs>
        <linearGradient id={id + 'sky'} x2="0" y2="1">
          <stop stopColor="#092c37" />
          <stop offset=".36" stopColor="#14535d" />
          <stop offset=".62" stopColor="#73bdb3" />
          <stop offset=".78" stopColor="#f7dda9" />
        </linearGradient>
        <radialGradient id={id + 'haze'}>
          <stop stopColor="#ffe197" stopOpacity=".85" />
          <stop offset="1" stopColor="#ffe4ac" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + 'water'} x2="0" y2="1">
          <stop stopColor="#67ada5" />
          <stop offset=".5" stopColor="#23606a" />
          <stop offset="1" stopColor="#0b303a" />
        </linearGradient>
        <linearGradient id={id + 'mist'} x2="0" y2="1">
          <stop stopColor="#9cd7c3" stopOpacity="0" />
          <stop offset="1" stopColor="#e8f1c9" stopOpacity=".69" />
        </linearGradient>
        <path id={id + 'gull'} d="M-14 -6Q-4 -6 0 0Q5 -9 16 -10Q5 -6 1 3L-1 3Q-5 -3 -14 -6" fill="#183c43" />
      </defs>
      <rect width="800" height="900" fill={ref('sky')} />
      {lake.stars}
      <ellipse cx="488" cy="526" rx="348" ry="246" fill={ref('haze')} />
      {[113, 161, 222, 295].map((r) => (
        <circle key={r} cx="492" cy="477" r={r} fill="none" stroke="#fdf4ca" opacity=".2" strokeWidth=".85" />
      ))}
      <circle cx="492" cy="477" r="71" fill="#ffe5ad" />
      <use href={'#' + id + 'gull'} transform="translate(313 437) rotate(12)" />
      <use href={'#' + id + 'gull'} transform="translate(352 407) scale(.8)" />
      <use href={'#' + id + 'gull'} transform="translate(279 420) scale(.6)" />
      <use href={'#' + id + 'gull'} transform="translate(372 384) scale(.4)" />
      <rect y="640" width="800" height="260" fill={ref('water')} />
      {lake.ridges.map((d, i) => (
        <g key={i}>
          <path d={d} fill={['#6aaaa4', '#4f8f90', '#326f77', '#1f5762', '#123e4b', '#0b313e'][i]} />
          {i < 3 && <rect y={456 + i * 36} width="800" height={188 - i * 30} fill={ref('mist')} />}
        </g>
      ))}
      <path
        fill="#164952"
        opacity=".55"
        d="M0 691H356L230 718L294 722L150 747L199 754L0 793ZM800 675H410L595 697L557 703L689 715L588 725L800 788Z"
      />
      {lake.glints}
      <g className="boat" transform="translate(346 741)">
        <path d="M-82 10Q-6 -1 83 10M-119 15Q-12 0 101 15" stroke="#b4d7c6" fill="none" opacity=".5" />
        <path fill="#072e38" d="M-44 -4Q0 2 43 -4L29 6H-30Z" />
        <path fill="#fff7d1" d="M2 -8L2 -88Q-7 -52 -33 -8Z" />
        <path fill="#edb479" d="M6 -8L6 -70Q25 -47 29 -8Z" />
        <path fill="#f1ce95" d="M2 -8H-33L-8 -20Z" />
        <path stroke="#0a3a40" strokeWidth="2" d="M4 -93V0" />
        <path fill="#ff9167" d="M3 -92v8l-21 -3Z" />
        <path fill="#ffe3a8" opacity=".26" d="M-30 11H27L2 17L21 20H-23L5 25H-16L2 56Z" />
      </g>
    </svg>
  );
});
