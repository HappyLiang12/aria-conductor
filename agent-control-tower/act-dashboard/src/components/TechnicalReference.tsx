import type { ReactElement } from 'react';
import { useCopyToClipboard } from '../hooks/use-copy-to-clipboard';
import { referencePayload, type TechnicalReference } from '../utils/reference';
import { Button } from './ui/button';

export interface CopyReferenceButtonProps {
  reference: TechnicalReference;
  /** Visible label; defaults to the shared "Copy reference" copy. */
  label?: string;
  className?: string;
  size?: 'xs' | 'sm' | 'icon-xs';
  variant?: 'ghost' | 'outline';
}

/**
 * The debug affordance every technical reference routes through: the id is
 * copied to the clipboard, the surface keeps showing only a human label.
 */
export function CopyReferenceButton({
  reference,
  label = 'Copy reference',
  className,
  size = 'xs',
  variant = 'ghost',
}: CopyReferenceButtonProps): ReactElement {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      className={className}
      title={`Copy the ${reference.label} reference for debugging`}
      aria-label={isCopied ? `${label} copied` : `${label} for ${reference.label}`}
      onClick={() => copyToClipboard(referencePayload(reference))}
    >
      {isCopied ? 'Copied' : label}
    </Button>
  );
}

export default CopyReferenceButton;
