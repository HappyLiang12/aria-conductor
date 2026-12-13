import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { LiveVideoOverlay, LIVE_AR_OVERLAY_TESTID } from '../LiveVideoOverlay';
import type { ArPrimitive } from '../../../hooks/useAriaLive';

const RENDERS: ArPrimitive[] = [
  {
    renderId: 'highlight-1',
    primitive: 'highlight',
    target: { label: '5mm hex key', bbox: [0.4, 0.2, 0.2, 0.15] },
  },
  {
    renderId: 'label-1',
    primitive: 'label',
    target: { bbox: [0.1, 0.6, 0.2, 0.1] },
    text: 'torque wrench',
  },
  {
    renderId: 'arrow-1',
    primitive: 'arrow_to',
    target: { bbox: [0.7, 0.3, 0.2, 0.2] },
    text: 'here',
  },
];

describe('LiveVideoOverlay', () => {
  it('draws highlight, label and arrow_to primitives', () => {
    const { container } = render(<LiveVideoOverlay primitives={RENDERS} />);

    expect(container.querySelector(`[data-testid="${LIVE_AR_OVERLAY_TESTID}"]`)).not.toBeNull();
    expect(container.querySelectorAll('[data-primitive="highlight"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-primitive="label"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-primitive="arrow_to"]')).toHaveLength(1);

    // The highlight is a real SVG rect inside the overlay.
    const highlight = container.querySelector('[data-primitive="highlight"] rect');
    expect(highlight?.tagName.toLowerCase()).toBe('rect');

    expect(container.textContent).toContain('torque wrench');
    expect(container.textContent).toContain('here');
  });

  it('moves each render by its render id and drops expired ones when cleared', () => {
    const { container, rerender } = render(<LiveVideoOverlay primitives={RENDERS} />);
    expect(container.querySelectorAll('[data-render-id]')).toHaveLength(3);

    rerender(<LiveVideoOverlay primitives={[]} />);
    expect(container.querySelectorAll('[data-primitive]')).toHaveLength(0);
  });
});
