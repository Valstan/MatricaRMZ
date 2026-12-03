import type { CSSProperties } from 'react';

import type { ReleaseWelcomeVariant } from '@matricarmz/shared';

/**
 * Оформление окна приветствия (промт КАРМАНА #162).
 *
 * Три варианта живут в программе одновременно; какой показать — решает главный процесс
 * по `clientId` и номеру релиза, сюда приходит уже выбранный.
 *
 * Всё рисуется CSS-анимациями и лёгкой SVG-графикой: парк машин слабый, тяжёлый DOM
 * (canvas, сотни узлов) в окне, которое открывается после каждого обновления,
 * недопустимо.
 *
 * Зимнее оформление (заказ владельца 03.12.2026): логотип завода (файл от владельца,
 * едет в программе — `electron-app/resources/welcome-logo.png`) летает по небу,
 * снег падает бумажными снежинками, внизу сугробы и ёлка с гирляндами, а Дед Мороз с
 * оленями пролетает сквозь метель быстро.
 */

export type EnginePartKind = 'gear' | 'piston' | 'bolt' | 'nut' | 'ring' | 'rod' | 'valve' | 'spark';

export function renderEnginePartSvg(kind: EnginePartKind) {
  switch (kind) {
    case 'gear':
      return (
        <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
          <g fill="currentColor">
            <path d="M30 2h4l1 6 6 1 3-5 3.5 2-1 6 5 4 5-3 2.5 3-4 5 2 6-6 1-1 6h-4l-1-6-6-1-3 5-3.5-2.5 3-5-5-4-5 3-2.5-3.5 5-4-2-6 6-1 1-6-5-3 2.5-3.5 6-1z" />
            <circle cx="32" cy="32" r="9" fill="rgba(15,23,42,0.55)" />
            <circle cx="32" cy="32" r="5.5" fill="currentColor" />
          </g>
        </svg>
      );
    case 'piston':
      return (
        <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
          <g fill="currentColor">
            <rect x="18" y="6" width="28" height="22" rx="3" />
            <rect x="20" y="9" width="24" height="2" fill="rgba(15,23,42,0.5)" />
            <rect x="20" y="13" width="24" height="2" fill="rgba(15,23,42,0.5)" />
            <rect x="20" y="17" width="24" height="2" fill="rgba(15,23,42,0.5)" />
            <rect x="28" y="28" width="8" height="14" />
            <circle cx="32" cy="50" r="9" fill="none" stroke="currentColor" strokeWidth="4" />
            <circle cx="32" cy="50" r="3" />
          </g>
        </svg>
      );
    case 'bolt':
      return (
        <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
          <g fill="currentColor">
            <polygon points="32,4 50,14 50,28 32,38 14,28 14,14" />
            <polygon points="32,12 44,18 44,26 32,32 20,26 20,18" fill="rgba(15,23,42,0.5)" />
            <rect x="29" y="34" width="6" height="26" />
            <path d="M28 38h8M28 42h8M28 46h8M28 50h8M28 54h8" stroke="rgba(15,23,42,0.45)" strokeWidth="1.5" />
          </g>
        </svg>
      );
    case 'nut':
      return (
        <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
          <g fill="currentColor">
            <polygon points="32,6 54,18 54,46 32,58 10,46 10,18" />
            <circle cx="32" cy="32" r="11" fill="rgba(15,23,42,0.6)" />
            <circle cx="32" cy="32" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.6" />
          </g>
        </svg>
      );
    case 'ring':
      return (
        <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
          <g fill="none" stroke="currentColor" strokeWidth="5">
            <circle cx="32" cy="32" r="22" />
          </g>
          <path d="M30 8h4l-1 4-2 0z" fill="currentColor" />
        </svg>
      );
    case 'rod':
      return (
        <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
          <g fill="currentColor">
            <circle cx="32" cy="12" r="9" />
            <circle cx="32" cy="12" r="4" fill="rgba(15,23,42,0.6)" />
            <path d="M28 18 L24 50 L40 50 L36 18 Z" />
            <ellipse cx="32" cy="54" rx="14" ry="6" />
            <ellipse cx="32" cy="54" rx="7" ry="3" fill="rgba(15,23,42,0.6)" />
          </g>
        </svg>
      );
    case 'valve':
      return (
        <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
          <g fill="currentColor">
            <ellipse cx="32" cy="50" rx="16" ry="8" />
            <ellipse cx="32" cy="50" rx="10" ry="4" fill="rgba(15,23,42,0.55)" />
            <rect x="29" y="8" width="6" height="40" />
            <rect x="26" y="6" width="12" height="4" />
          </g>
        </svg>
      );
    case 'spark':
      return (
        <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
          <g fill="currentColor">
            <rect x="26" y="4" width="12" height="10" rx="1.5" />
            <polygon points="22,16 42,16 40,22 24,22" />
            <polygon points="24,24 40,24 38,32 26,32" fill="rgba(15,23,42,0.55)" />
            <rect x="28" y="34" width="8" height="14" />
            <polygon points="30,48 34,48 32,60" />
          </g>
        </svg>
      );
    default:
      return null;
  }
}

/** Летающие детали завода — нынешнее сине-фиолетовое оформление. */
const AURORA_PARTS: Array<{ kind: EnginePartKind; cls: string }> = [
  { kind: 'gear', cls: 'release-welcome-part--gear-1' },
  { kind: 'piston', cls: 'release-welcome-part--piston-1' },
  { kind: 'bolt', cls: 'release-welcome-part--bolt-1' },
  { kind: 'nut', cls: 'release-welcome-part--nut-1' },
  { kind: 'ring', cls: 'release-welcome-part--ring-1' },
  { kind: 'gear', cls: 'release-welcome-part--gear-2' },
  { kind: 'rod', cls: 'release-welcome-part--rod-1' },
  { kind: 'valve', cls: 'release-welcome-part--valve-1' },
  { kind: 'spark', cls: 'release-welcome-part--spark-1' },
  { kind: 'gear', cls: 'release-welcome-part--gear-3' },
  { kind: 'bolt', cls: 'release-welcome-part--bolt-2' },
  { kind: 'ring', cls: 'release-welcome-part--ring-2' },
  { kind: 'nut', cls: 'release-welcome-part--nut-2' },
  { kind: 'piston', cls: 'release-welcome-part--piston-2' },
  { kind: 'gear', cls: 'release-welcome-part--gear-4' },
  { kind: 'piston', cls: 'release-welcome-part--piston-3' },
  { kind: 'bolt', cls: 'release-welcome-part--bolt-3' },
  { kind: 'nut', cls: 'release-welcome-part--nut-3' },
  { kind: 'ring', cls: 'release-welcome-part--ring-3' },
  { kind: 'rod', cls: 'release-welcome-part--rod-2' },
  { kind: 'valve', cls: 'release-welcome-part--valve-2' },
  { kind: 'spark', cls: 'release-welcome-part--spark-2' },
];

/** Побеги вьюнка: снизу вверх, на концах — детали завода. */
const VINES: Array<{ x: number; width: number; delay: number; kind: EnginePartKind }> = [
  { x: 7, width: 62, delay: 0.2, kind: 'piston' },
  { x: 21, width: 48, delay: 1.1, kind: 'gear' },
  { x: 33, width: 78, delay: 0.6, kind: 'valve' },
  { x: 47, width: 54, delay: 1.9, kind: 'nut' },
  { x: 58, width: 70, delay: 1.4, kind: 'ring' },
  { x: 71, width: 44, delay: 2.4, kind: 'bolt' },
  { x: 82, width: 60, delay: 0.9, kind: 'rod' },
  { x: 93, width: 50, delay: 2.8, kind: 'piston' },
];

/** Снежинки: размер, скорость, момент появления и куда их сдувает ветром. */
const FLAKES: Array<{ x: number; size: number; delay: number; duration: number; drift: number }> = [
  { x: 4, size: 22, delay: 0, duration: 9.5, drift: 6 },
  { x: 11, size: 14, delay: 1.7, duration: 12, drift: -9 },
  { x: 18, size: 28, delay: 0.6, duration: 8, drift: 4 },
  { x: 25, size: 16, delay: 2.9, duration: 13.5, drift: -12 },
  { x: 31, size: 24, delay: 1.2, duration: 10.5, drift: 8 },
  { x: 37, size: 12, delay: 3.6, duration: 14, drift: -5 },
  { x: 43, size: 26, delay: 0.3, duration: 9, drift: 10 },
  { x: 49, size: 16, delay: 2.1, duration: 12.5, drift: -7 },
  { x: 55, size: 20, delay: 4.2, duration: 11, drift: 5 },
  { x: 61, size: 14, delay: 1.4, duration: 13, drift: -11 },
  { x: 67, size: 28, delay: 2.6, duration: 8.8, drift: 9 },
  { x: 73, size: 12, delay: 0.9, duration: 14.5, drift: -4 },
  { x: 79, size: 24, delay: 3.2, duration: 10, drift: 7 },
  { x: 85, size: 16, delay: 1.9, duration: 12.8, drift: -13 },
  { x: 91, size: 26, delay: 5, duration: 9.2, drift: 3 },
  { x: 96, size: 14, delay: 2.3, duration: 13.2, drift: -8 },
];

/** Ёлочные игрушки, висят сверху. */
const ORNAMENTS: Array<{ x: number; delay: number; color: 'red' | 'green' | 'gold' }> = [
  { x: 9, delay: 0.2, color: 'red' },
  { x: 27, delay: 1.1, color: 'gold' },
  { x: 46, delay: 0.6, color: 'green' },
  { x: 64, delay: 1.7, color: 'red' },
  { x: 83, delay: 0.9, color: 'gold' },
];

/**
 * Бумажная снежинка: луч с «насечками», как вырезают ножницами из бумаги.
 *
 * Вся снежинка — ОДИН путь (шесть лучей + ответвления + шестиугольник в середине):
 * на слабых машинах парка сотня отдельных узлов в окне недопустима.
 */
function paperFlakePath(seed: number): string {
  const cx = 12;
  const cy = 12;
  const r = 10.4;
  const phase = ((seed % 4) * 15 * Math.PI) / 180;
  const parts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const a = phase + (i * 2 * Math.PI) / 6;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    parts.push(`M ${(cx + dx * 2.4).toFixed(2)} ${(cy + dy * 2.4).toFixed(2)} L ${(cx + dx * r).toFixed(2)} ${(cy + dy * r).toFixed(2)}`);
    // Две пары ответвлений — «вырезанные» узоры бумажной снежинки.
    const branches: Array<[number, number]> = [
      [0.6, 3.4],
      [0.82, 2.4],
    ];
    for (const [t, len] of branches) {
      const bx = cx + dx * r * t;
      const by = cy + dy * r * t;
      for (const s of [1, -1]) {
        const ba = a + (s * Math.PI) / 3;
        parts.push(
          `M ${bx.toFixed(2)} ${by.toFixed(2)} L ${(bx + Math.cos(ba) * len).toFixed(2)} ${(by + Math.sin(ba) * len).toFixed(2)}`,
        );
      }
    }
  }
  // Середина — шестиугольник, вырезанный из той же бумаги.
  const hex: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const a = phase + (i * 2 * Math.PI) / 6;
    const px = cx + Math.cos(a) * 2.6;
    const py = cy + Math.sin(a) * 2.6;
    hex.push(`${i === 0 ? 'M' : 'L'} ${px.toFixed(2)} ${py.toFixed(2)}`);
  }
  parts.push(`${hex.join(' ')} Z`);
  return parts.join(' ');
}

function PaperFlakeSvg({ seed }: { seed: number }) {
  return (
    <svg className="release-welcome-paperflake" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path
        className="release-welcome-paperflake-cut"
        d={paperFlakePath(seed)}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Ёлочные огни: положение на ветках и момент, когда лампочка вспыхивает. */
const TREE_LIGHTS: Array<{ x: number; y: number; color: string; delay: number }> = [
  { x: 80, y: 62, color: '#ffd43b', delay: 0.1 },
  { x: 66, y: 78, color: '#ff6b6b', delay: 0.55 },
  { x: 94, y: 78, color: '#69db7c', delay: 0.9 },
  { x: 56, y: 98, color: '#4dabf7', delay: 1.3 },
  { x: 80, y: 92, color: '#ffd43b', delay: 0.25 },
  { x: 104, y: 98, color: '#ff6b6b', delay: 1.6 },
  { x: 46, y: 122, color: '#69db7c', delay: 0.75 },
  { x: 68, y: 116, color: '#ffd43b', delay: 1.45 },
  { x: 92, y: 116, color: '#4dabf7', delay: 0.4 },
  { x: 114, y: 122, color: '#ff6b6b', delay: 1.05 },
  { x: 34, y: 148, color: '#ffd43b', delay: 1.75 },
  { x: 56, y: 142, color: '#ff6b6b', delay: 0.2 },
  { x: 80, y: 140, color: '#69db7c', delay: 0.85 },
  { x: 104, y: 142, color: '#4dabf7', delay: 1.5 },
  { x: 126, y: 148, color: '#ffd43b', delay: 0.5 },
  { x: 22, y: 172, color: '#ff6b6b', delay: 1.2 },
  { x: 46, y: 166, color: '#ffd43b', delay: 0.35 },
  { x: 70, y: 164, color: '#4dabf7', delay: 1.65 },
  { x: 94, y: 166, color: '#69db7c', delay: 0.65 },
  { x: 118, y: 164, color: '#ffd43b', delay: 1.35 },
  { x: 140, y: 172, color: '#ff6b6b', delay: 0.05 },
];

/** Ёлка с гирляндами — стоит на сугробе, огни перемигиваются. */
function ChristmasTreeSvg() {
  return (
    <svg className="release-welcome-tree" viewBox="0 0 160 220" xmlns="http://www.w3.org/2000/svg">
      <rect x="72" y="186" width="16" height="28" rx="3" fill="#5b3a1e" />
      {/* Ярусы ели — тёмно-зелёные, со снегом на плечах. */}
      <path d="M80 18 L40 92 H120 Z" fill="#14532d" />
      <path d="M80 18 L40 92 H120 Z" fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="2" />
      <path d="M80 44 L28 128 H132 Z" fill="#166534" />
      <path d="M80 44 L28 128 H132 Z" fill="none" stroke="rgba(255,255,255,0.5)" strokeWidth="2" />
      <path d="M80 72 L16 166 H144 Z" fill="#15803d" />
      <path d="M80 72 L16 166 H144 Z" fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth="2" />
      <path d="M80 100 L4 200 H156 Z" fill="#166534" />
      <path d="M80 100 L4 200 H156 Z" fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth="2" />
      {/* Гирлянда — зигзаг по веткам. */}
      <path
        d="M60 60 L80 74 L100 60 M44 92 L60 106 L80 92 L100 106 L116 92 M30 130 L46 144 L62 130 L80 144 L98 130 L114 144 L130 130 M16 170 L34 184 L52 170 L70 184 L90 170 L108 184 L126 170 L144 184"
        fill="none"
        stroke="#f59f00"
        strokeWidth="2"
        strokeLinecap="round"
        opacity="0.85"
      />
      {/* Огни на гирлянде. */}
      {TREE_LIGHTS.map((l, i) => (
        <circle
          key={i}
          className="release-welcome-garland-light"
          cx={l.x}
          cy={l.y}
          r="3.4"
          fill={l.color}
          style={{ animationDelay: `${l.delay}s` }}
        />
      ))}
      {/* Звезда на макушке. */}
      <path
        className="release-welcome-tree-star"
        d="M80 2 L84 12 L95 12 L86 19 L90 30 L80 23 L70 30 L74 19 L65 12 L76 12 Z"
        fill="#ffd43b"
      />
    </svg>
  );
}

/** Дед Мороз с оленями и санями — пролетает сквозь метель. */
function SleighSvg() {
  return (
    <svg className="release-welcome-sleigh-art" viewBox="0 0 300 130" xmlns="http://www.w3.org/2000/svg">
      {/* След от скорости — сзади по ходу движения (сани летят справа налево). */}
      <g stroke="rgba(255,255,255,0.5)" strokeWidth="2" strokeLinecap="round">
        <path d="M244 44 H298" />
        <path d="M262 64 H300" />
        <path d="M248 84 H292" />
      </g>
      {/* Второй олень (позади). */}
      <g opacity="0.8">
        <path d="M108 62 L136 62 L142 52 L152 56 L150 64 L160 66 L156 76 L140 74 L134 82 L120 80 L116 70 L104 70 Z" fill="#8a5a2b" />
        <path d="M156 66 L168 58 L164 48 M164 56 L174 48 M164 60 L176 60" stroke="#4a2f16" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        <path d="M120 80 L116 94 M136 80 L138 94" stroke="#4a2f16" strokeWidth="2.4" strokeLinecap="round" />
      </g>
      {/* Олень впереди. */}
      <g>
        <path d="M152 66 L186 66 L194 54 L206 58 L203 68 L216 70 L211 82 L192 80 L184 90 L168 88 L163 76 L148 76 Z" fill="#a06a33" />
        <path d="M206 70 L220 60 L215 48 M215 58 L227 48 M216 64 L230 64" stroke="#4a2f16" strokeWidth="2.6" fill="none" strokeLinecap="round" />
        <path d="M168 88 L163 104 M190 86 L193 104" stroke="#4a2f16" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="206" cy="62" r="1.8" fill="#111827" />
      </g>
      {/* Сбруйка от оленей к саням. */}
      <path d="M160 66 L214 64 L230 74" stroke="#e2e8f0" strokeWidth="1.6" fill="none" opacity="0.8" strokeDasharray="5 4" />
      {/* Сани. */}
      <path d="M228 74 L268 74 L276 96 L222 96 Z" fill="#b91c1c" />
      <path d="M224 96 L278 96" stroke="#f8fafc" strokeWidth="3" strokeLinecap="round" />
      <path d="M228 74 C236 62, 258 58, 268 70" stroke="#f8fafc" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      {/* Дед Мороз. */}
      <g>
        <path d="M232 74 L248 74 L252 44 L236 44 Z" fill="#dc2626" />
        <circle cx="244" cy="38" r="9" fill="#f8fafc" />
        <path d="M244 46 L240 66 L248 66 Z" fill="#f8fafc" />
        <path d="M236 34 L252 34 L250 27 L238 27 Z" fill="#dc2626" />
        <circle cx="244" cy="24" r="3.4" fill="#f8fafc" />
        <path d="M252 52 L268 44" stroke="#8b5a2b" strokeWidth="2.6" strokeLinecap="round" />
      </g>
    </svg>
  );
}

export type ReleaseWelcomeDecorProps = {
  variant: ReleaseWelcomeVariant;
  /**
   * Логотип завода (`data:`-URL). Файл владельца едет в программе
   * (`electron-app/resources/welcome-logo.png`); если файла нет — рисуем заглушку.
   */
  logoDataUrl?: string | null | undefined;
};

export function ReleaseWelcomeDecor({ variant, logoDataUrl }: ReleaseWelcomeDecorProps) {
  if (variant === 'vines') return <VinesDecor />;
  if (variant === 'snow') return <SnowDecor logoDataUrl={logoDataUrl} />;
  return <AuroraDecor />;
}

function AuroraDecor() {
  return (
    <div className="release-welcome-decor release-welcome-decor--aurora" aria-hidden="true">
      <div className="release-welcome-aurora release-welcome-aurora--one" />
      <div className="release-welcome-aurora release-welcome-aurora--two" />
      <div className="release-welcome-aurora release-welcome-aurora--three" />
      <div className="release-welcome-parts">
        {AURORA_PARTS.map((p, i) => (
          <span key={i} className={`release-welcome-part release-welcome-part--${p.kind} ${p.cls}`}>
            {renderEnginePartSvg(p.kind)}
          </span>
        ))}
      </div>
      <div className="release-welcome-embers">
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={`release-welcome-ember release-welcome-ember--${n}`} />
        ))}
      </div>
    </div>
  );
}

function VinesDecor() {
  return (
    <div className="release-welcome-decor release-welcome-decor--vines" aria-hidden="true">
      {VINES.map((vine, i) => (
        <span
          key={i}
          className="release-welcome-vine"
          style={
            {
              left: `${vine.x}%`,
              width: `${vine.width}px`,
              animationDelay: `${vine.delay}s`,
              '--vine-delay': `${vine.delay}s`,
            } as CSSProperties
          }
        >
          <svg className="release-welcome-vine-stem" viewBox="0 0 60 240" xmlns="http://www.w3.org/2000/svg">
            <path
              d="M30 240 C 56 192, 6 150, 34 100 C 58 56, 18 30, 30 4"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            />
          </svg>
          <span className="release-welcome-vine-leaf release-welcome-vine-leaf--one" />
          <span className="release-welcome-vine-leaf release-welcome-vine-leaf--two" />
          <span className={`release-welcome-vine-tip release-welcome-vine-tip--${vine.kind}`}>
            {renderEnginePartSvg(vine.kind)}
          </span>
        </span>
      ))}
    </div>
  );
}

function SnowDecor({ logoDataUrl }: { logoDataUrl?: string | null | undefined }) {
  return (
    <div className="release-welcome-decor release-welcome-decor--snow" aria-hidden="true">
      {/* Логотип — слой ниже снежинок: он летит на заднем плане. */}
      <div className="release-welcome-logo">
        <div className="release-welcome-logo-body">
          {logoDataUrl ? (
            <img className="release-welcome-logo-image" src={logoDataUrl} alt="" />
          ) : (
            <span className="release-welcome-logo-placeholder">ЛОГОТИП</span>
          )}
        </div>
      </div>

      {/* Дед Мороз с оленями пролетает сквозь метель — быстро, мимо окна. */}
      <div className="release-welcome-sleigh">
        <SleighSvg />
      </div>

      {/* Сугробы и ёлка с гирляндами. */}
      <div className="release-welcome-snowdrift">
        <svg
          className="release-welcome-drifts"
          viewBox="0 0 1000 260"
          preserveAspectRatio="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            className="release-welcome-drift release-welcome-drift--back"
            d="M0 128 C 90 96, 180 150, 280 132 C 380 114, 470 168, 570 146 C 670 124, 760 176, 860 150 C 920 135, 960 152, 1000 144 L1000 260 L0 260 Z"
          />
          <path
            className="release-welcome-drift release-welcome-drift--mid"
            d="M0 178 C 120 150, 240 198, 360 176 C 480 154, 600 204, 720 182 C 840 160, 930 196, 1000 186 L1000 260 L0 260 Z"
          />
          <path
            className="release-welcome-drift release-welcome-drift--front"
            d="M0 220 C 140 198, 280 236, 430 218 C 580 200, 720 234, 860 220 C 930 213, 970 226, 1000 222 L1000 260 L0 260 Z"
          />
        </svg>
        <ChristmasTreeSvg />
      </div>

      <div className="release-welcome-ornaments">
        {ORNAMENTS.map((o, i) => (
          <span
            key={i}
            className="release-welcome-ornament"
            style={{ left: `${o.x}%`, animationDelay: `${o.delay}s` }}
          >
            <span className="release-welcome-ornament-string" />
            <span className={`release-welcome-ornament-ball release-welcome-ornament-ball--${o.color}`} />
          </span>
        ))}
      </div>

      <div className="release-welcome-flakes">
        {FLAKES.map((f, i) => (
          <span
            key={i}
            className="release-welcome-flake"
            style={
              {
                left: `${f.x}%`,
                width: `${f.size}px`,
                height: `${f.size}px`,
                animationDelay: `${f.delay}s`,
                animationDuration: `${f.duration}s`,
                '--drift': `${f.drift}vw`,
                // Разброс по экрану на случай, когда анимации выключены.
                '--rest-y': `${12 + ((i * 37) % 74)}%`,
                '--flake-spin': `${(i % 2 === 0 ? 1 : -1) * (6 + (i % 5) * 2)}deg`,
                '--flake-spin-delay': `${(i % 7) * 0.9}s`,
              } as CSSProperties
            }
          >
            <PaperFlakeSvg seed={i} />
          </span>
        ))}
      </div>
    </div>
  );
}
