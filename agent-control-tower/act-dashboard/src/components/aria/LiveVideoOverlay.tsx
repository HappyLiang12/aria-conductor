import type { ReactElement } from 'react';
import type { ArPrimitive } from '../../hooks/useAriaLive';

/**
 * The web AR overlay (Phase 3.2): draws the active `ar_render` primitives over
 * the live `<video>` preview.
 *
 * Coordinates are normalized `[x, y, w, h]` in `[0, 1]` (top-left origin), the
 * only space the live channel accepts, so the SVG viewBox is `0 0 1 1` and the
 * element scales with the preview. Painting uses the C design tokens through
 * `currentColor`, so the overlay follows the theme instead of hard-coding hues.
 *
 * Every drawable carries `data-primitive`, which is what the overlay test pins.
 */

export const LIVE_AR_OVERLAY_TESTID = 'live-ar-overlay';

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULT_BOX: Box = { x: 0.35, y: 0.4, w: 0.3, h: 0.2 };

function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** The render's target box, or the render's own `bbox`, or a centered default. */
function boxOf(primitive: ArPrimitive): Box {
  const raw = primitive.target?.bbox ?? primitive.bbox;
  if (!Array.isArray(raw) || raw.length < 4) return DEFAULT_BOX;
  const [x, y, w, h] = raw.map((value) => clamp01(Number(value)));
  return {
    x,
    y,
    w: Math.max(w, 0.02),
    h: Math.max(h, 0.02),
  };
}

function center(box: Box): { cx: number; cy: number } {
  return { cx: box.x + box.w / 2, cy: box.y + box.h / 2 };
}

function labelText(primitive: ArPrimitive): string {
  return primitive.text ?? primitive.target?.label ?? '';
}

function Highlight({ box }: { box: Box }): ReactElement {
  return (
    <rect
      x={box.x}
      y={box.y}
      width={box.w}
      height={box.h}
      rx={0.012}
      fill="none"
      stroke="currentColor"
      strokeWidth={0.006}
      className="text-primary"
      vectorEffect="non-scaling-stroke"
    />
  );
}

function ArrowTo({ box, text }: { box: Box; text: string }): ReactElement {
  const { cx, cy } = center(box);
  // From the bottom-center of the frame toward the target center.
  const fromX = 0.5;
  const fromY = 0.98;
  const dx = cx - fromX;
  const dy = cy - fromY;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  // Stop the shaft at the box edge rather than under the target.
  const shaftEndX = cx - ux * Math.max(box.w, box.h) * 0.35;
  const shaftEndY = cy - uy * Math.max(box.w, box.h) * 0.35;
  // Two arrowhead barbs behind the tip, rotated ±28°.
  const head = 0.04;
  const angle = Math.atan2(uy, ux);
  const barb = (spread: number) => ({
    x: shaftEndX - Math.cos(angle + spread) * head,
    y: shaftEndY - Math.sin(angle + spread) * head,
  });
  const left = barb(Math.PI / 7);
  const right = barb(-Math.PI / 7);
  return (
    <g className="text-primary">
      <line
        x1={fromX}
        y1={fromY}
        x2={shaftEndX}
        y2={shaftEndY}
        stroke="currentColor"
        strokeWidth={0.006}
        vectorEffect="non-scaling-stroke"
      />
      <polygon
        points={`${shaftEndX},${shaftEndY} ${left.x},${left.y} ${right.x},${right.y}`}
        fill="currentColor"
      />
      {text ? (
        <text x={shaftEndX} y={shaftEndY - head - 0.01} fontSize={0.045} fill="currentColor" textAnchor="middle">
          {text}
        </text>
      ) : null}
    </g>
  );
}

function Label({ box, text }: { box: Box; text: string }): ReactElement {
  if (!text) return <g />;
  const { cx } = center(box);
  const width = Math.min(0.9, Math.max(0.12, text.length * 0.028));
  const x = clamp01(cx - width / 2);
  const y = clamp01(box.y + box.h + 0.015);
  return (
    <g className="text-foreground">
      <rect x={x} y={y} width={width} height={0.075} rx={0.035} fill="currentColor" opacity={0.85} />
      <text x={x + width / 2} y={y + 0.05} fontSize={0.04} fill="var(--background)" textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

function Step({ box, text }: { box: Box; text: string }): ReactElement {
  const x = clamp01(box.x);
  const y = clamp01(box.y - 0.08);
  return (
    <g className="text-primary">
      <rect x={x} y={y} width={0.34} height={0.065} rx={0.03} fill="currentColor" />
      <text x={x + 0.02} y={y + 0.045} fontSize={0.04} fill="var(--primary-foreground)" textAnchor="start">
        {text || 'Step'}
      </text>
    </g>
  );
}

function Timer({ text, durationS }: { text: string; durationS?: number }): ReactElement {
  const shown = text || (durationS && durationS > 0 ? `${durationS}s` : 'Timer');
  const width = Math.min(0.5, Math.max(0.12, shown.length * 0.028));
  const x = 0.5 - width / 2;
  return (
    <g className="text-foreground">
      <rect x={x} y={0.03} width={width} height={0.07} rx={0.035} fill="currentColor" opacity={0.85} />
      <text x={0.5} y={0.075} fontSize={0.04} fill="var(--background)" textAnchor="middle">
        {shown}
      </text>
    </g>
  );
}

export interface LiveVideoOverlayProps {
  primitives: ArPrimitive[];
  className?: string;
}

export function LiveVideoOverlay({ primitives, className }: LiveVideoOverlayProps) {
  return (
    <svg
      data-testid={LIVE_AR_OVERLAY_TESTID}
      className={`pointer-events-none absolute inset-0 h-full w-full ${className ?? ''}`}
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {primitives.map((primitive) => {
        const box = boxOf(primitive);
        switch (primitive.primitive) {
          case 'highlight':
            return (
              <g key={primitive.renderId} data-primitive="highlight" data-render-id={primitive.renderId}>
                <Highlight box={box} />
              </g>
            );
          case 'arrow_to':
            return (
              <g key={primitive.renderId} data-primitive="arrow_to" data-render-id={primitive.renderId}>
                <ArrowTo box={box} text={labelText(primitive)} />
              </g>
            );
          case 'label':
            return (
              <g key={primitive.renderId} data-primitive="label" data-render-id={primitive.renderId}>
                <Label box={box} text={labelText(primitive)} />
              </g>
            );
          case 'step':
            return (
              <g key={primitive.renderId} data-primitive="step" data-render-id={primitive.renderId}>
                <Step box={box} text={labelText(primitive)} />
              </g>
            );
          case 'timer':
            return (
              <g key={primitive.renderId} data-primitive="timer" data-render-id={primitive.renderId}>
                <Timer text={labelText(primitive)} durationS={primitive.durationS} />
              </g>
            );
          default:
            return null;
        }
      })}
    </svg>
  );
}

export default LiveVideoOverlay;
