import type { ReactNode } from 'react';
import { cn } from 'cn';

/**
 * The single page frame for routed surfaces: one gutter, one max width and the
 * bottom safe area the floating Aria orb needs. Chat uses its own full-height
 * split layout.
 */
export function PageFrame({ children, className }: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mx-auto w-full max-w-[1400px] px-4 pt-4 pb-24 sm:px-6 sm:pt-6', className)}>
      {children}
    </div>
  );
}

export default PageFrame;
