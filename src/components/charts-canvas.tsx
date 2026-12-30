import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { CountryChannel, GraphBand, NetworkInfo, SpectrumSegment } from '../types';
import {
  CHART_PALETTE,
  bandLabel,
  clamp,
  displaySsid,
  formatClock,
  genHex,
  qualityWord,
  securityShort,
  widthLabel,
  type ChartPalette,
} from '../lib/format';
import { buildBandAxis, networkInBand, type BandAxis } from '../lib/channelPlan';
import { t, type TranslationKey } from '../lib/i18n';
import { useI18n } from '../hooks/useI18n';

export type ChartTheme = 'dark' | 'light';

const DPR_CAP = 2.5;
const MONO = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, Consolas, monospace';
const SANS = '"Manrope Variable", "Manrope", "Segoe UI", system-ui, sans-serif';

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

export function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  return { ref, w: size.w, h: size.h };
}

function setupCanvas(
  canvas: HTMLCanvasElement | null,
  w: number,
  h: number,
): CanvasRenderingContext2D | null {
  if (!canvas || w < 2 || h < 2) return null;
  const dpr = Math.min(DPR_CAP, Math.max(1, window.devicePixelRatio || 1));
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return hex;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return m * pow;
}

function crisp(v: number): number {
  return Math.round(v) + 0.5;
}

/* ------------------------------------------------------------------ */
/* Spectrum chart (per band, canvas)                                   */
/* ------------------------------------------------------------------ */

export type SpectrumBand = GraphBand;

const SPECTRUM_EMPTY_KEY: Record<SpectrumBand, TranslationKey> = {
  '24': 'charts.spectrumEmpty24',
  '5': 'charts.spectrumEmpty5',
  '6': 'charts.spectrumEmpty6',
};

const SPECTRUM_ARIA_KEY: Record<SpectrumBand, TranslationKey> = {
  '24': 'charts.spectrumAria24',
  '5': 'charts.spectrumAria5',
  '6': 'charts.spectrumAria6',
};

const Y_TOP = -20;
const Y_BOTTOM = -100;
const Y_TICKS = [-20, -40, -60, -80, -100];

interface SpectrumLayout {
  plotL: number;
  plotR: number;
  plotT: number;
  plotB: number;
  plotW: number;
  plotH: number;
  fLo: number;
  fHi: number;
}

/**
 * Plot rectangle + frequency domain. The domain comes from the band axis
 * (country channel plan extended by whatever is seen in the air), so a
 * non-standard channel is never clipped at the edge of the graph.
 */
function spectrumLayout(w: number, h: number, axis: BandAxis): SpectrumLayout {
  const compact = w < 430;
  const plotL = compact ? 30 : 36;
  const plotR = Math.max(plotL + 24, w - 10);
  const plotT = 34;
  const plotB = Math.max(plotT + 20, h - 22);
  return {
    plotL,
    plotR,
    plotT,
    plotB,
    plotW: plotR - plotL,
    plotH: plotB - plotT,
    fLo: axis.fLo,
    fHi: axis.fHi,
  };
}

function peakColor(pal: ChartPalette, rank: number): string {
  return pal.gen[rank] ?? pal.gen[0] ?? '#94a3b8';
}

/** Skirt width (MHz) of the trapezoid dome beyond the flat channel shelf. */
function segmentTransition(widthMhz: number): number {
  return Math.max(4, Math.min(20, widthMhz * 0.2));
}

interface DomeGeometry {
  xL: number;
  xR: number;
  topY: number;
  bottomY: number;
  shelf: number;
  h: number;
  r: number;
  s: number;
  bL: number;
  bR: number;
}

function domeGeometry(
  xL: number,
  xR: number,
  topY: number,
  bottomY: number,
  slopePx: number,
): DomeGeometry {
  const shelf = Math.max(1, xR - xL);
  const h = Math.max(1, bottomY - topY);
  const r = Math.max(0, Math.min(6, shelf * 0.22, h * 0.45));
  const s = Math.max(1.5, slopePx);
  return { xL, xR, topY, bottomY, shelf, h, r, s, bL: xL - s, bR: xR + s };
}

/**
 * Traces a trapezoid dome with a flat top shelf (channel width) and smooth
 * skirt slopes down to the noise floor. `close` adds the baseline for fills;
 * without it the path is a clean open outline for stroking.
 */
function traceDome(ctx: CanvasRenderingContext2D, g: DomeGeometry, close: boolean) {
  const { xL, xR, topY, bottomY, h, r, s, bL, bR } = g;
  ctx.moveTo(bL, bottomY);
  ctx.bezierCurveTo(
    bL + s * 0.42,
    bottomY - h * 0.5,
    xL - s * 0.08,
    topY + h * 0.12,
    xL + r * 0.35,
    topY + r * 0.28,
  );
  ctx.quadraticCurveTo(xL + r * 0.12, topY, xL + r, topY);
  ctx.lineTo(xR - r, topY);
  ctx.quadraticCurveTo(xR - r * 0.12, topY, xR - r * 0.35, topY + r * 0.28);
  ctx.bezierCurveTo(
    xR + s * 0.08,
    topY + h * 0.12,
    bR - s * 0.42,
    bottomY - h * 0.5,
    bR,
    bottomY,
  );
  if (close) ctx.closePath();
}

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function quadAt(p0: number, p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return u * u * p0 + 2 * u * t * p1 + t * t * p2;
}

/**
 * Sampled outline of the exact dome traced by `traceDome`. Hit-testing uses
 * this polygon so the pointer reacts to the real trapezoid (flat shelf,
 * rounded shoulders and curved skirts), not to a flat band at the shelf.
 */
function domePolygon(g: DomeGeometry): Array<[number, number]> {
  const { xL, xR, topY, bottomY, h, r, s, bL, bR } = g;
  const pts: Array<[number, number]> = [];
  const cubicSteps = 10;
  const quadSteps = 4;

  // Left skirt: bottom-left corner up to the left shoulder.
  const l3x = xL + r * 0.35;
  const l3y = topY + r * 0.28;
  for (let i = 0; i <= cubicSteps; i += 1) {
    const t = i / cubicSteps;
    pts.push([
      cubicAt(bL, bL + s * 0.42, xL - s * 0.08, l3x, t),
      cubicAt(bottomY, bottomY - h * 0.5, topY + h * 0.12, l3y, t),
    ]);
  }
  // Left rounded shoulder.
  for (let i = 1; i <= quadSteps; i += 1) {
    const t = i / quadSteps;
    pts.push([quadAt(l3x, xL + r * 0.12, xL + r, t), quadAt(l3y, topY, topY, t)]);
  }
  // Flat top shelf.
  pts.push([xR - r, topY]);
  // Right rounded shoulder.
  const r3x = xR - r * 0.35;
  const r3y = topY + r * 0.28;
  for (let i = 1; i <= quadSteps; i += 1) {
    const t = i / quadSteps;
    pts.push([quadAt(xR - r, xR - r * 0.12, r3x, t), quadAt(topY, topY, r3y, t)]);
  }
  // Right skirt down to the bottom-right corner.
  for (let i = 1; i <= cubicSteps; i += 1) {
    const t = i / cubicSteps;
    pts.push([
      cubicAt(r3x, xR + s * 0.08, bR - s * 0.42, bR, t),
      cubicAt(r3y, topY + h * 0.12, bottomY - h * 0.5, bottomY, t),
    ]);
  }
  return pts;
}

function pointInPolygon(px: number, py: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const crosses = yi > py !== yj > py;
    if (crosses && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointInDome(px: number, py: number, g: DomeGeometry): boolean {
  const tol = 1.25;
  if (py < g.topY - tol || py > g.bottomY + tol) return false;
  if (px < g.bL - tol || px > g.bR + tol) return false;
  const poly = domePolygon(g);
  // A tiny tolerance keeps the cursor "on" the traced stroke as well as inside it.
  return (
    pointInPolygon(px, py, poly) ||
    pointInPolygon(px + tol * 0.7, py, poly) ||
    pointInPolygon(px - tol * 0.7, py, poly) ||
    pointInPolygon(px, py + tol * 0.7, poly) ||
    pointInPolygon(px, py - tol * 0.7, poly)
  );
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Geometry of one segment's dome (as actually drawn), or null when clipped out. */
function segmentDome(
  L: SpectrumLayout,
  xOf: (f: number) => number,
  seg: SpectrumSegment,
  peakY: number,
  bottomY: number,
): DomeGeometry | null {
  const half = Math.max(1, seg.widthMhz / 2);
  const trans = segmentTransition(seg.widthMhz);
  if (seg.centerMhz - half - trans > L.fHi || seg.centerMhz + half + trans < L.fLo) return null;
  const xL = xOf(seg.centerMhz - half);
  const xR = xOf(seg.centerMhz + half);
  const slopePx = Math.max(2, xOf(seg.centerMhz - half) - xOf(seg.centerMhz - half - trans));
  return domeGeometry(xL, xR, peakY, bottomY, slopePx);
}

interface SpectrumOptions {
  fillSelectedDome: boolean;
  spectrumMask: boolean;
  noiseLevelDbm: number;
}

function drawSpectrum(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  band: SpectrumBand,
  axis: BandAxis,
  networks: NetworkInfo[],
  theme: ChartTheme,
  selectedKey: string | null,
  connectedKey: string | null,
  hoverKey: string | null,
  options: SpectrumOptions,
) {
  const pal = CHART_PALETTE[theme];
  const L = spectrumLayout(w, h, axis);
  const xOf = (f: number) => L.plotL + ((f - L.fLo) / (L.fHi - L.fLo)) * L.plotW;
  const yOf = (dbm: number) => L.plotT + ((Y_TOP - dbm) / (Y_TOP - Y_BOTTOM)) * L.plotH;

  /* plot background */
  ctx.fillStyle = theme === 'dark' ? 'rgba(255,255,255,0.018)' : 'rgba(9,9,11,0.02)';
  ctx.fillRect(L.plotL, L.plotT, L.plotW, L.plotH);

  /* horizontal grid + dBm labels */
  ctx.font = `10px ${MONO}`;
  ctx.textBaseline = 'middle';
  for (const tick of Y_TICKS) {
    const y = crisp(yOf(tick));
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(L.plotL, y);
    ctx.lineTo(L.plotR, y);
    ctx.stroke();
    ctx.fillStyle = pal.muted;
    ctx.textAlign = 'right';
    ctx.fillText(String(tick), L.plotL - 6, y);
  }

  /* axis captions */
  ctx.textBaseline = 'alphabetic';
  ctx.font = `9.5px ${MONO}`;
  ctx.fillStyle = pal.muted;
  ctx.textAlign = 'left';
  ctx.fillText(t('common.units.dbm'), 4, 11);
  ctx.textAlign = 'right';
  ctx.fillText(t('charts.mhz'), L.plotR, 11);

  /* frequency ticks (top) */
  const freqStep = niceStep((L.fHi - L.fLo) / Math.max(2, Math.floor(L.plotW / 74)));
  const firstFreq = Math.ceil(L.fLo / freqStep) * freqStep;
  ctx.font = `9.5px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  for (let f = firstFreq; f <= L.fHi + 1e-6; f += freqStep) {
    const x = crisp(xOf(f));
    if (x < L.plotL || x > L.plotR) continue;
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, L.plotT);
    ctx.lineTo(x, L.plotB);
    ctx.stroke();
    ctx.fillStyle = pal.muted;
    const label = String(Math.round(f));
    ctx.fillText(label, clamp(x, L.plotL + 14, L.plotR - 14), 24);
  }

  /* channel ticks (bottom): country plan channels + non-standard channels from the air */
  ctx.strokeStyle = pal.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(L.plotL, crisp(L.plotB));
  ctx.lineTo(L.plotR, crisp(L.plotB));
  ctx.stroke();
  ctx.font = `9.5px ${MONO}`;
  ctx.textAlign = 'center';
  let lastLabelX = -Infinity;
  for (const tick of axis.channels) {
    const x = xOf(tick.frequencyMhz);
    if (x < L.plotL - 1 || x > L.plotR + 1) continue;
    // Channels seen in the air outside the selected country plan get a taller tick.
    const tickLen = tick.inPlan ? 3 : 5;
    ctx.strokeStyle = tick.inPlan ? pal.axis : pal.muted;
    ctx.beginPath();
    ctx.moveTo(crisp(x), crisp(L.plotB));
    ctx.lineTo(crisp(x), crisp(L.plotB) + tickLen);
    ctx.stroke();
    if (x - lastLabelX >= 19 && x > L.plotL + 6 && x < L.plotR - 6) {
      ctx.fillStyle = tick.inPlan ? pal.muted : pal.text;
      ctx.fillText(String(tick.channel), x, L.plotB + 15);
      lastLabelX = x;
    }
  }

  /* optional noise-floor mask (shaded band below the configured noise level) */
  if (options.spectrumMask) {
    const noise = clamp(options.noiseLevelDbm, Y_BOTTOM, Y_TOP);
    const ny = yOf(noise);
    ctx.save();
    ctx.fillStyle = theme === 'dark' ? 'rgba(148,163,184,0.075)' : 'rgba(71,85,105,0.075)';
    ctx.fillRect(L.plotL, ny, L.plotW, L.plotB - ny);
    ctx.strokeStyle = theme === 'dark' ? 'rgba(148,163,184,0.5)' : 'rgba(71,85,105,0.5)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(L.plotL, crisp(ny));
    ctx.lineTo(L.plotR, crisp(ny));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `9.5px ${MONO}`;
    ctx.fillStyle = pal.muted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(t('charts.noise', { noise: Math.round(noise) }), L.plotL + 6, ny - 3);
    ctx.restore();
  }

  /* networks in the domain (offline networks are hidden from the spectrum) */
  const visible = networks.filter(
    (net) =>
      !net.offline &&
      networkInBand(net, band) &&
      net.segments.some(
        (seg) => seg.centerMhz + seg.widthMhz / 2 >= L.fLo && seg.centerMhz - seg.widthMhz / 2 <= L.fHi,
      ),
  );

  if (visible.length === 0) {
    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(t(SPECTRUM_EMPTY_KEY[band]), L.plotL + L.plotW / 2, L.plotT + L.plotH / 2);
    return;
  }

  const ordered = [...visible].sort((a, b) => a.rssi - b.rssi);
  const bottomY = yOf(Y_BOTTOM);
  const hoveredNet = hoverKey
    ? visible.find((net) => net.bssid.toLowerCase() === hoverKey) ?? null
    : null;

  ctx.save();
  ctx.beginPath();
  ctx.rect(L.plotL, L.plotT - 0.5, L.plotW, L.plotH + 1);
  ctx.clip();

  for (const net of ordered) {
    const key = net.bssid.toLowerCase();
    const isSel = selectedKey === key;
    const isConn = connectedKey === key;
    const isHover = hoverKey === key;
    const dimmed = hoverKey != null && !isHover && !isSel;
    const color = peakColor(pal, net.generationRank);
    const rssi = clamp(net.rssi, Y_BOTTOM, Y_TOP);
    const peakY = yOf(rssi);
    const filledSelected = isSel && options.fillSelectedDome;
    const fillAlpha = dimmed
      ? 0.035
      : filledSelected
        ? 0.5
        : isHover || isSel
          ? 0.32
          : isConn
            ? 0.22
            : 0.14;
    const strokeAlpha = dimmed ? 0.3 : isHover || isSel ? 1 : isConn ? 0.96 : 0.86;
    const lineWidth = isHover || isSel ? 2 : isConn ? 1.8 : 1.3;

    for (const seg of net.segments) {
      // Trapezoid dome: flat shelf exactly over the channel width, skirts on both sides.
      const dome = segmentDome(L, xOf, seg, peakY, bottomY);
      if (!dome) continue;

      const grad = ctx.createLinearGradient(0, peakY, 0, bottomY);
      grad.addColorStop(0, hexToRgba(color, fillAlpha));
      grad.addColorStop(1, hexToRgba(color, 0.02));

      ctx.beginPath();
      traceDome(ctx, dome, true);
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      traceDome(ctx, dome, false);
      ctx.strokeStyle = hexToRgba(color, strokeAlpha);
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    }
  }

  /* hovered trapezoid: re-traced on top of the others with a bright contour + glow */
  if (hoveredNet) {
    const color = peakColor(pal, hoveredNet.generationRank);
    const peakY = yOf(clamp(hoveredNet.rssi, Y_BOTTOM, Y_TOP));
    for (const seg of hoveredNet.segments) {
      const dome = segmentDome(L, xOf, seg, peakY, bottomY);
      if (!dome) continue;
      ctx.beginPath();
      traceDome(ctx, dome, true);
      ctx.fillStyle = hexToRgba(color, 0.14);
      ctx.fill();
      ctx.beginPath();
      traceDome(ctx, dome, false);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = hexToRgba(color, 0.35);
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.6;
      ctx.shadowColor = hexToRgba(color, 0.6);
      ctx.shadowBlur = 9;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
    }
  }

  /* markers above the flat shelf of the first visible segment (on top of every dome) */
  for (const net of ordered) {
    const key = net.bssid.toLowerCase();
    const isSel = selectedKey === key;
    const isConn = connectedKey === key;
    const isHover = hoverKey === key;
    if (!isSel && !isConn && !isHover) continue;
    const primary = net.segments.find(
      (seg) =>
        seg.centerMhz + seg.widthMhz / 2 >= L.fLo && seg.centerMhz - seg.widthMhz / 2 <= L.fHi,
    );
    if (!primary) continue;
    const peakY = yOf(clamp(net.rssi, Y_BOTTOM, Y_TOP));
    const px = clamp(xOf(primary.centerMhz), L.plotL + 3, L.plotR - 3);
    ctx.beginPath();
    ctx.arc(px, peakY, isHover || isSel ? 3.4 : 2.8, 0, Math.PI * 2);
    ctx.fillStyle = peakColor(pal, net.generationRank);
    ctx.fill();
    ctx.strokeStyle = pal.surface;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();

  /* SSID labels above peaks with simple vertical collision avoidance */
  interface Candidate {
    text: string;
    color: string;
    x: number;
    y: number;
    priority: number;
    width: number;
    isHover: boolean;
  }
  const candidates: Candidate[] = [];
  for (const net of visible) {
    const key = net.bssid.toLowerCase();
    const seg =
      net.segments.find(
        (s) => s.centerMhz + s.widthMhz / 2 >= L.fLo && s.centerMhz - s.widthMhz / 2 <= L.fHi,
      ) ?? null;
    if (!seg) continue;
    const isSel = selectedKey === key;
    const isConn = connectedKey === key;
    const isHover = hoverKey === key;
    const text = displaySsid(net);
    ctx.font = isHover ? `700 10.5px ${SANS}` : `600 10px ${SANS}`;
    const width = ctx.measureText(text).width;
    if (width > L.plotW - 8) continue;
    candidates.push({
      text,
      color: peakColor(pal, net.generationRank),
      x: clamp(xOf(seg.centerMhz), L.plotL + width / 2 + 3, L.plotR - width / 2 - 3),
      y: yOf(clamp(net.rssi, Y_BOTTOM, Y_TOP)) - 6,
      priority: (isHover ? 8 : 0) + (isSel ? 3 : 0) + (isConn ? 2 : 0) + clamp((net.rssi + 100) / 200, 0, 1),
      width,
      isHover,
    });
  }
  candidates.sort((a, b) => b.priority - a.priority);

  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  let drawn = 0;
  for (const c of candidates) {
    if (drawn >= 18) break;
    let y = c.y;
    const rowH = c.isHover ? 13 : 11;
    const collides = (yy: number) =>
      placed.some((r) => !(c.x + c.width / 2 + 2 < r.x1 || c.x - c.width / 2 - 2 > r.x2 || yy + 1 < r.y1 || yy - rowH > r.y2));
    let guard = 0;
    while (collides(y) && y - rowH > L.plotT + 9 && guard < 8) {
      y -= rowH;
      guard += 1;
    }
    if (collides(y)) {
      if (c.priority < 2) continue;
      y = L.plotT + 9 + (drawn % 2) * rowH;
    }
    const x1 = c.x - c.width / 2;
    const x2 = c.x + c.width / 2;
    placed.push({ x1: x1 - 2, y1: y - rowH, x2: x2 + 2, y2: y });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    if (c.isHover) {
      // Highlighted SSID label: a tinted pill with a coloured outline.
      ctx.beginPath();
      roundRectPath(ctx, x1 - 4, y - 12, c.width + 8, 15, 4);
      ctx.fillStyle = hexToRgba(c.color, 0.24);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(c.color, 0.9);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = `700 10.5px ${SANS}`;
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, c.x, y);
    } else {
      ctx.font = `600 10px ${SANS}`;
      ctx.strokeStyle = pal.surface;
      ctx.lineWidth = 3;
      ctx.strokeText(c.text, c.x, y);
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, c.x, y);
    }
    drawn += 1;
  }
}

interface HoverState {
  bssid: string;
  x: number;
  y: number;
}

export interface SpectrumCanvasProps {
  band: SpectrumBand;
  /** Channels allowed by the selected country plan (drives the X axis). */
  channels?: readonly CountryChannel[];
  networks: NetworkInfo[];
  theme: ChartTheme;
  selectedBssid: string | null;
  connectedBssid: string | null;
  onSelect: (bssid: string) => void;
  onOpenDetails: (net: NetworkInfo) => void;
  fillSelectedDome?: boolean;
  spectrumMask?: boolean;
  noiseLevelDbm?: number;
}

export function SpectrumCanvas({
  band,
  channels,
  networks,
  theme,
  selectedBssid,
  connectedBssid,
  onSelect,
  onOpenDetails,
  fillSelectedDome = false,
  spectrumMask = false,
  noiseLevelDbm = -85,
}: SpectrumCanvasProps) {
  const { t: tr, locale } = useI18n();
  const { ref, w, h } = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);

  const selectedKey = selectedBssid?.toLowerCase() ?? null;
  const connectedKey = connectedBssid?.toLowerCase() ?? null;
  const hoverKey = hover?.bssid ?? null;

  // Country plan + non-standard channels from the air -> X axis of this band.
  const axis = useMemo(
    () => buildBandAxis(band, channels, networks),
    [band, channels, networks],
  );

  useEffect(() => {
    const ctx = setupCanvas(canvasRef.current, w, h);
    if (!ctx) return;
    drawSpectrum(ctx, w, h, band, axis, networks, theme, selectedKey, connectedKey, hoverKey, {
      fillSelectedDome,
      spectrumMask,
      noiseLevelDbm,
    });
  }, [
    w,
    h,
    band,
    axis,
    networks,
    theme,
    selectedKey,
    connectedKey,
    hoverKey,
    fillSelectedDome,
    spectrumMask,
    noiseLevelDbm,
    locale,
  ]);

  const pick = (clientX: number, clientY: number): NetworkInfo | null => {
    const canvas = canvasRef.current;
    if (!canvas || w < 10 || h < 10) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const L = spectrumLayout(w, h, axis);
    // The domes are clipped to the plot rectangle, so points outside it never hit.
    if (mx < L.plotL || mx > L.plotR || my < L.plotT || my > L.plotB) return null;
    const xOf = (f: number) => L.plotL + ((f - L.fLo) / (L.fHi - L.fLo)) * L.plotW;
    const yOf = (dbm: number) => L.plotT + ((Y_TOP - dbm) / (Y_TOP - Y_BOTTOM)) * L.plotH;
    const bottomY = yOf(Y_BOTTOM);
    let best: NetworkInfo | null = null;
    let bestRssi = -Infinity;
    let bestShelf = Infinity;
    let bestPeakDist = Infinity;

    for (const net of networks) {
      if (net.offline || !networkInBand(net, band)) continue;
      const peakY = yOf(clamp(net.rssi, Y_BOTTOM, Y_TOP));
      if (my < peakY - 1.25 || my > bottomY + 1.25) continue;
      let shelf = Infinity;
      for (const seg of net.segments) {
        const dome = segmentDome(L, xOf, seg, peakY, bottomY);
        if (!dome) continue;
        if (pointInDome(mx, my, dome)) {
          shelf = Math.min(shelf, dome.xR - dome.xL);
        }
      }
      if (!Number.isFinite(shelf)) continue;
      const peakDist = Math.abs(my - peakY);
      // Domes are painted by RSSI ascending, so the strongest one is on top:
      // pick the topmost trapezoid under the cursor. Ties fall back to the
      // narrower shelf and then to the peak closest to the pointer.
      const better =
        best === null ||
        net.rssi > bestRssi + 1e-6 ||
        (Math.abs(net.rssi - bestRssi) <= 1e-6 &&
          (shelf < bestShelf - 1e-6 ||
            (Math.abs(shelf - bestShelf) <= 1e-6 && peakDist < bestPeakDist)));
      if (better) {
        best = net;
        bestRssi = net.rssi;
        bestShelf = shelf;
        bestPeakDist = peakDist;
      }
    }
    return best;
  };

  const handleMove = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    const net = pick(event.clientX, event.clientY);
    if (!net) {
      if (hover) setHover(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    setHover((prev) =>
      prev && prev.bssid === net.bssid && Math.abs(prev.x - x) < 1 && Math.abs(prev.y - y) < 1
        ? prev
        : { bssid: net.bssid, x, y },
    );
  };

  const hoveredNet = hover ? networks.find((n) => n.bssid.toLowerCase() === hover.bssid) ?? null : null;

  const tipW = 208;
  const tipLeft = hover ? clamp(hover.x + 14 + tipW > w ? hover.x - 14 - tipW : hover.x + 14, 6, Math.max(6, w - tipW - 6)) : 0;
  const tipTop = hover ? clamp(hover.y - 12, 6, Math.max(6, h - 112)) : 0;

  return (
    <div className="cv-fill" ref={ref}>
      <canvas
        ref={canvasRef}
        className="cv-canvas"
        role="img"
        aria-label={tr(SPECTRUM_ARIA_KEY[band])}
        style={{ cursor: hoveredNet ? 'pointer' : undefined }}
        onMouseMove={handleMove}
        onMouseLeave={() => setHover(null)}
        onClick={(event) => {
          const net = pick(event.clientX, event.clientY);
          if (net) onSelect(net.bssid);
        }}
        onDoubleClick={(event) => {
          const net = pick(event.clientX, event.clientY);
          if (net) onOpenDetails(net);
        }}
      />
      {hover && hoveredNet && (
        <div className="spec-tip" style={{ left: tipLeft, top: tipTop, width: tipW }} role="tooltip">
          <div className="spec-tip-head">
            <i style={{ background: genHex(hoveredNet.generationRank) }} />
            <b>{displaySsid(hoveredNet)}</b>
            {connectedKey === hoveredNet.bssid.toLowerCase() && <span>{tr('charts.connected')}</span>}
          </div>
          <div className="spec-tip-row">
            <span>
              {tr('charts.tipLevel', { rssi: hoveredNet.rssi, quality: hoveredNet.quality })} ·{' '}
              {qualityWord(hoveredNet.quality)}
            </span>
            <span>
              {bandLabel(hoveredNet.band)} · {tr('charts.channel', { channel: hoveredNet.channel })} ·{' '}
              {widthLabel(hoveredNet.width)}
            </span>
            <span>
              {hoveredNet.generation} · {securityShort(hoveredNet.securityCategory)}
              {hoveredNet.vendor ? ` · ${hoveredNet.vendor}` : ''}
            </span>
          </div>
          <div className="spec-tip-hint">{tr('charts.tipHint')}</div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Live time-series line chart (canvas)                                */
/* ------------------------------------------------------------------ */

export interface TimeSeriesPoint {
  t: number;
  v: number;
}

export interface TimeSeries {
  id: string;
  name: string;
  color: string;
  points: TimeSeriesPoint[];
}

export interface TimeSeriesCanvasProps {
  series: TimeSeries[];
  theme: ChartTheme;
  yDomain?: [number, number];
  yTicks?: number[];
  emptyText?: string;
}

function formatAxisValue(v: number, step: number): string {
  if (Math.abs(v) >= 10000) return `${(v / 1000).toFixed(0)}k`;
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(step < 500 ? 1 : 0)}k`;
  if (step < 1) return v.toFixed(1);
  return String(Math.round(v));
}

export function TimeSeriesCanvas({ series, theme, yDomain, yTicks, emptyText }: TimeSeriesCanvasProps) {
  const { locale } = useI18n();
  const { ref, w, h } = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const ctx = setupCanvas(canvasRef.current, w, h);
    if (!ctx) return;
    const pal = CHART_PALETTE[theme];
    const padL = 44;
    const padR = 12;
    const padT = 10;
    const padB = 22;
    const plotL = padL;
    const plotR = Math.max(padL + 20, w - padR);
    const plotT = padT;
    const plotB = Math.max(padT + 20, h - padB);
    const plotW = plotR - plotL;
    const plotH = plotB - plotT;

    const populated = series.filter((s) => s.points.length > 0);

    if (populated.length === 0) {
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      for (let i = 0; i <= 3; i += 1) {
        const y = crisp(plotT + (plotH * i) / 3);
        ctx.beginPath();
        ctx.moveTo(plotL, y);
        ctx.lineTo(plotR, y);
        ctx.stroke();
      }
      ctx.fillStyle = pal.muted;
      ctx.font = `11px ${SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(emptyText ?? t('charts.noData'), plotL + plotW / 2, plotT + plotH / 2);
      return;
    }

    /* domains */
    let tMin = Infinity;
    let tMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const s of populated) {
      for (const p of s.points) {
        if (p.t < tMin) tMin = p.t;
        if (p.t > tMax) tMax = p.t;
        if (p.v < vMin) vMin = p.v;
        if (p.v > vMax) vMax = p.v;
      }
    }
    if (tMax - tMin < 1000) {
      tMin -= 1000;
      tMax += 1000;
    }

    let lo: number;
    let hi: number;
    let ticks: number[];
    let step: number;
    if (yDomain) {
      lo = yDomain[0];
      hi = yDomain[1];
      ticks =
        yTicks && yTicks.length > 1
          ? yTicks
          : Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
      step = Math.abs(ticks[1] - ticks[0]);
    } else {
      const span = Math.max(1, vMax - vMin);
      const paddedLo = vMin - span * 0.12;
      const paddedHi = vMax + span * 0.12;
      step = niceStep((paddedHi - paddedLo) / 4);
      lo = Math.floor(paddedLo / step) * step;
      hi = Math.ceil(paddedHi / step) * step;
      if (hi <= lo) hi = lo + step;
      if (lo < 0 && vMin >= 0) lo = 0;
      ticks = [];
      for (let v = lo; v <= hi + step * 1e-6; v += step) ticks.push(v);
    }

    const xOf = (t: number) => plotL + ((t - tMin) / (tMax - tMin)) * plotW;
    const yOf = (v: number) => plotT + ((hi - v) / (hi - lo)) * plotH;

    /* horizontal grid + y labels */
    ctx.font = `9.5px ${MONO}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (const tick of ticks) {
      const y = crisp(clamp(yOf(tick), plotT, plotB));
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotL, y);
      ctx.lineTo(plotR, y);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.fillText(formatAxisValue(tick, step), plotL - 6, y);
    }

    /* x labels (clock time) */
    const tickCount = plotW < 300 ? 3 : plotW < 560 ? 4 : 5;
    ctx.textBaseline = 'alphabetic';
    for (let i = 0; i < tickCount; i += 1) {
      const t = tMin + ((tMax - tMin) * i) / (tickCount - 1);
      const x = clamp(xOf(t), plotL + 14, plotR - 14);
      ctx.fillStyle = pal.muted;
      ctx.textAlign = i === 0 ? 'left' : i === tickCount - 1 ? 'right' : 'center';
      if (i === 0) ctx.fillText(formatClock(t), plotL, plotB + 15);
      else if (i === tickCount - 1) ctx.fillText(formatClock(t), plotR, plotB + 15);
      else ctx.fillText(formatClock(t), x, plotB + 15);
    }

    /* series */
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotL, plotT - 2, plotW + 2, plotH + 4);
    ctx.clip();

    const single = populated.length === 1;
    for (const s of populated) {
      const pts = [...s.points].sort((a, b) => a.t - b.t);
      if (single && pts.length > 1) {
        const grad = ctx.createLinearGradient(0, plotT, 0, plotB);
        grad.addColorStop(0, hexToRgba(s.color, 0.24));
        grad.addColorStop(1, hexToRgba(s.color, 0.01));
        ctx.beginPath();
        ctx.moveTo(xOf(pts[0].t), plotB);
        for (const p of pts) ctx.lineTo(xOf(p.t), yOf(p.v));
        ctx.lineTo(xOf(pts[pts.length - 1].t), plotB);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }
      if (pts.length > 1) {
        ctx.beginPath();
        pts.forEach((p, i) => {
          const x = xOf(p.t);
          const y = yOf(p.v);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 1.8;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      const last = pts[pts.length - 1];
      ctx.beginPath();
      ctx.arc(xOf(last.t), yOf(last.v), 2.8, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();
      ctx.strokeStyle = pal.surface;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.restore();
  }, [w, h, series, theme, yDomain, yTicks, emptyText, locale]);

  return (
    <div className="cv-fill" ref={ref}>
      <canvas ref={canvasRef} className="cv-canvas" role="img" aria-label={t('charts.timeseriesAria')} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Sparkline (detail sheet)                                            */
/* ------------------------------------------------------------------ */

export function Sparkline({
  points,
  color,
  theme,
  height = 56,
}: {
  points: TimeSeriesPoint[];
  color: string;
  theme: ChartTheme;
  height?: number;
}) {
  const { locale } = useI18n();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const draw = () => {
      const rect = wrap.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = height;
      const ctx = setupCanvas(canvas, w, h);
      if (!ctx) return;
      const pal = CHART_PALETTE[theme];
      const plotL = 2;
      const plotR = Math.max(plotL + 20, w - 34);
      const plotT = 6;
      const plotB = h - 6;
      ctx.font = `9px ${MONO}`;
      ctx.fillStyle = pal.muted;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      if (points.length === 0) {
        ctx.textAlign = 'center';
        ctx.font = `10.5px ${SANS}`;
        ctx.fillText(t('charts.noHistory'), w / 2, h / 2);
        return;
      }
      const sorted = [...points].sort((a, b) => a.t - b.t);
      const vals = sorted.map((p) => p.v);
      let lo = Math.min(...vals);
      let hi = Math.max(...vals);
      if (hi - lo < 1) {
        lo -= 1;
        hi += 1;
      } else {
        const pad = (hi - lo) * 0.12;
        lo -= pad;
        hi += pad;
      }
      const tMin = sorted[0].t;
      const tMax = sorted[sorted.length - 1].t;
      const xOf = (t: number) => plotL + (tMax === tMin ? 0.5 : (t - tMin) / (tMax - tMin)) * (plotR - plotL);
      const yOf = (v: number) => plotT + ((hi - v) / (hi - lo)) * (plotB - plotT);

      /* reference lines */
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      for (let i = 0; i < 3; i += 1) {
        const y = crisp(plotT + ((plotB - plotT) * i) / 2);
        ctx.beginPath();
        ctx.moveTo(plotL, y);
        ctx.lineTo(plotR, y);
        ctx.stroke();
      }
      /* right-side min / mid / max labels */
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'left';
      ctx.fillText(String(Math.round(hi - (hi - lo) * 0.12)), plotR + 5, plotT);
      ctx.fillText(String(Math.round((hi + lo) / 2)), plotR + 5, (plotT + plotB) / 2);
      ctx.fillText(String(Math.round(lo + (hi - lo) * 0.12)), plotR + 5, plotB);

      if (sorted.length > 1) {
        const grad = ctx.createLinearGradient(0, plotT, 0, plotB);
        grad.addColorStop(0, hexToRgba(color, 0.3));
        grad.addColorStop(1, hexToRgba(color, 0.02));
        ctx.beginPath();
        ctx.moveTo(xOf(sorted[0].t), plotB);
        for (const p of sorted) ctx.lineTo(xOf(p.t), yOf(p.v));
        ctx.lineTo(xOf(sorted[sorted.length - 1].t), plotB);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        sorted.forEach((p, i) => {
          if (i === 0) ctx.moveTo(xOf(p.t), yOf(p.v));
          else ctx.lineTo(xOf(p.t), yOf(p.v));
        });
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.7;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      const last = sorted[sorted.length - 1];
      ctx.beginPath();
      ctx.arc(xOf(last.t), yOf(last.v), 2.8, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = pal.surface;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };

    draw();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', draw);
      return () => window.removeEventListener('resize', draw);
    }
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [points, color, theme, height, locale]);

  return (
    <div className="spark" ref={wrapRef} style={{ height }}>
      <canvas ref={canvasRef} className="cv-canvas" role="img" aria-label={t('charts.signalAria')} />
    </div>
  );
}
