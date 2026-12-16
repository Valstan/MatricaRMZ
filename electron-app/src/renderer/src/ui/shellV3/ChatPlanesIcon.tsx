/**
 * Иконка постоянной плашки «ЧАТ» — три бумажных самолётика (в духе Телеграма).
 *
 * Заказ владельца 10.12.2026: прежняя иконка плашки (эмодзи-гаечный ключ) не
 * говорила ни о чём — заменили своей векторной. Один главный самолёт в центре и
 * два поменьше по бокам; крылья малых слегка накрывают крылья главного, так что
 * строй читается, но каждый самолёт виден целиком. На главном самолёте — эмблема
 * РМЗ: тёмная плитка с белым поршнем и красным диском.
 *
 * Эмблема обведена из настоящего логотипа программы
 * (`electron-app/src/renderer/src/assets/logo_rmz.png`): пропорции сняты с оригинала
 * (плитка 24×36, белый поршень, красный диск #E31E24 — цвет пикселя логотипа), знак
 * не мылится даже в 5 пикселях. Плитка в знаке чуть темнее оригинала (оригинал —
 * серый #5B5B5B): на синем крыле серый не читается, а чёрный плитка с красным
 * диском читается и в светлой, и в тёмной теме.
 *
 * Эмблема — на каждом крыле главного самолёта (заказ владельца: «на его крыльях —
 * маленькие логотипы завода РМЗ»). Знаки крупные: две мелкие плитки на размере
 * плашки сливались в мусор — оператор видел чёрные пятна, а не знак.
 *
 * Рисунок статичен: ни анимации, ни сдвига при наведении — плашка не «плавает».
 */

/** Геометрия самолётика в локальных координатах (0..100): нос смотрит вверх-вправо. */
const NOSE = '90,26';
const WING_TOP = '34,23';
const NOTCH = '54,46';
const WING_BOT = '71,79';

/** Цвета: небо — светлое крыло, тень — нижнее; белый кант отделяет самолёты внахлёст. */
const PLANE_TOP = '#5CC5F0';
const PLANE_BOT = '#1E9BD7';
const PLANE_EDGE = '#0F7FB4';

function PaperPlane(props: { x: number; y: number; scale: number; marks?: boolean }) {
  const { x, y, scale, marks } = props;
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      {/* Верхнее крыло — солнечная сторона. */}
      <polygon points={`${NOSE} ${WING_TOP} ${NOTCH}`} fill={PLANE_TOP} />
      {/* Нижнее крыло — в тени. */}
      <polygon points={`${NOSE} ${NOTCH} ${WING_BOT}`} fill={PLANE_BOT} />
      {/* Сгиб: линия от выреза хвоста к носу. */}
      <path
        d={`M${NOTCH.replace(',', ' ')} L${NOSE.replace(',', ' ')} L${WING_BOT.replace(',', ' ')} Z`}
        fill="none"
        stroke={PLANE_EDGE}
        strokeWidth="1.2"
        strokeLinejoin="round"
        opacity="0.5"
      />
      {/* Белый кант по силуэту: внахлёт самолёты не сливаются в одно синее пятно. */}
      <polygon
        points={`${NOSE} ${WING_TOP} ${WING_BOT}`}
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      {marks ? (
        <>
          {/* Эмблема на каждом крыле главного самолёта — как на настоящих бортах. */}
          <RmzMark x={58} y={31} scale={0.46} />
          <RmzMark x={71.5} y={51.5} scale={0.38} />
        </>
      ) : null}
    </g>
  );
}

/** Эмблема РМЗ в локальных координатах 24×36 (обведена с логотипа программы). */
function RmzMark(props: { x: number; y: number; scale: number }) {
  const { x, y, scale } = props;
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <rect x="0" y="0" width="24" height="36" rx="1.2" fill="#1B1B1B" />
      {/* Белый поршень: два клина от верхних углов сходятся к диску, внизу — юбка. */}
      <circle cx="12" cy="20.9" r="9.1" fill="#FFFFFF" />
      <path d="M4.6 26 L19.4 26 L20.3 36 L3.7 36 Z" fill="#FFFFFF" />
      <path d="M0.9 1.2 L7.6 11.9" stroke="#FFFFFF" strokeWidth="2.4" />
      <path d="M23.1 1.2 L15.4 11.9" stroke="#FFFFFF" strokeWidth="2.4" />
      <circle cx="12" cy="20.9" r="7.45" fill="#E31E24" />
    </g>
  );
}

export function ChatPlanesIcon() {
  return (
    <svg viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg" focusable="false" aria-hidden="true">
      {/* Малые самолёты позади — их крылья уходят под крылья главного. */}
      <PaperPlane x={-17.1} y={-12.05} scale={0.55} />
      <PaperPlane x={39.9} y={41.95} scale={0.55} />
      {/* Главный самолёт — с эмблемой РМЗ на борту. */}
      <PaperPlane x={-12} y={-3} scale={1} marks />
    </svg>
  );
}
