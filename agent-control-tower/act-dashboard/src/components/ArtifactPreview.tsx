import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Code2, Download, ExternalLink, Eye, Maximize2, Minimize2 } from 'lucide-react';
import { cn } from 'cn';
import { artifactContentUrl } from '../api/artifacts';
import type { WorkflowArtifact } from '../api/dynamicWorkflows';
import { safeHttpUrl } from '../utils/safeHttpUrl';
import { Badge } from './ui/badge';
import { Button } from './ui/button';

export interface ArtifactPreviewProps {
  artifact: WorkflowArtifact;
  className?: string;
  /** Caps the media height; the default fits a three-up gallery. */
  mediaClassName?: string;
}

const MEDIA_CLASS = 'max-h-64 w-full rounded-sm border border-border bg-muted/30 object-contain';

function formatSize(sizeBytes: number | null): string | null {
  if (sizeBytes === null || !Number.isFinite(sizeBytes) || sizeBytes < 0) return null;
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function prettyContent(inlineContent: string | null, kind: string): string {
  if (!inlineContent) return '';
  if (kind !== 'JSON') return inlineContent;
  try {
    return JSON.stringify(JSON.parse(inlineContent), null, 2);
  } catch {
    return inlineContent;
  }
}

/**
 * One artifact, rendered by kind: media streams straight from
 * `GET /api/v1/artifacts/{id}/content` (Range-capable), HTML/REPORT render in a
 * scripts-only sandbox, links stay links, and text-ish kinds show a formatted
 * snippet with a download fallback. Shared by the workflow inspector, the
 * decision queue and the Aria assistant.
 */
export function ArtifactPreview({ artifact, className, mediaClassName }: ArtifactPreviewProps) {
  const [showSource, setShowSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenTriggerRef = useRef<HTMLButtonElement>(null);
  const exitFullscreenRef = useRef<HTMLButtonElement>(null);
  const wasFullscreenRef = useRef(false);
  const kind = (artifact.kind || 'TEXT').toUpperCase();
  const contentUrl = artifactContentUrl(artifact.id);
  const safeLinkUrl = kind === 'LINK' ? safeHttpUrl(artifact.storageUri) : null;
  const size = formatSize(artifact.sizeBytes);
  const isSandboxed = kind === 'HTML' || kind === 'REPORT';
  const isTextual = kind === 'JSON' || kind === 'TEXT' || kind === 'FILE';
  const frameSource = artifact.inlineContent
    ? { srcDoc: artifact.inlineContent }
    : { src: contentUrl };

  useEffect(() => {
    if (fullscreen) {
      wasFullscreenRef.current = true;
      exitFullscreenRef.current?.focus();
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          setFullscreen(false);
        }
      };
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }
    if (wasFullscreenRef.current) {
      wasFullscreenRef.current = false;
      fullscreenTriggerRef.current?.focus();
    }
  }, [fullscreen]);

  return (
    <figure
      className={cn(
        'm-0 flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3',
        className,
      )}
      data-testid={`artifact-preview-${artifact.id}`}
      data-artifact-kind={kind}
    >
      <figcaption className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-card-foreground" title={artifact.name}>
          {artifact.name}
        </span>
        <Badge variant="outline">{kind}</Badge>
        {size && <span className="text-xs text-muted-foreground">{size}</span>}
      </figcaption>

      {kind === 'IMAGE' && (
        <img
          src={contentUrl}
          alt={artifact.name}
          loading="lazy"
          className={cn(MEDIA_CLASS, mediaClassName)}
        />
      )}

      {kind === 'VIDEO' && (
        <video
          controls
          preload="metadata"
          src={contentUrl}
          aria-label={artifact.name}
          className={cn(MEDIA_CLASS, mediaClassName)}
        />
      )}

      {isSandboxed && (
        <div className="flex flex-col gap-2">
          {showSource ? (
            <pre
              className={cn(
                'm-0 overflow-auto rounded-sm border border-border bg-muted/30 p-2 font-mono text-xs leading-[18px] whitespace-pre-wrap break-words text-muted-foreground',
                expanded ? 'max-h-[460px]' : 'max-h-64',
              )}
              data-testid={`artifact-source-${artifact.id}`}
            >
              {artifact.inlineContent ?? 'Source is not stored inline; open the artifact content to read it.'}
            </pre>
          ) : (
            <iframe
              sandbox="allow-scripts"
              title={artifact.name}
              {...frameSource}
              className={cn(
                'w-full rounded-sm border border-border bg-white',
                expanded ? 'h-[460px]' : 'min-h-64',
                mediaClassName,
              )}
              data-testid={`artifact-frame-${artifact.id}`}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowSource((current) => !current)}
            >
              {showSource ? <Eye aria-hidden="true" /> : <Code2 aria-hidden="true" />}
              {showSource ? 'Preview' : 'View source'}
            </Button>
            {!showSource && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-pressed={expanded}
                  onClick={() => setExpanded((current) => !current)}
                >
                  {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
                  {expanded ? 'Collapse preview' : 'Expand full height'}
                </Button>
                <Button
                  ref={fullscreenTriggerRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setFullscreen(true)}
                >
                  <Maximize2 aria-hidden="true" />
                  Fullscreen
                </Button>
              </>
            )}
            <a
              href={contentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border px-2.5 text-[13px] leading-5 font-medium text-foreground hover:bg-muted"
            >
              <ExternalLink aria-hidden="true" className="size-4" />
              Open in new tab
            </a>
          </div>
          {fullscreen && typeof document !== 'undefined' && createPortal(
            <div
              className="fixed inset-0 z-[120] flex flex-col gap-2 bg-background/95 p-4 backdrop-blur-sm"
              role="dialog"
              aria-modal="true"
              aria-label={`${artifact.name} fullscreen preview`}
              data-testid={`artifact-fullscreen-${artifact.id}`}
            >
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-card-foreground">
                  {artifact.name}
                </span>
                <Button
                  ref={exitFullscreenRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setFullscreen(false)}
                >
                  <Minimize2 aria-hidden="true" />
                  Exit fullscreen
                </Button>
              </div>
              <iframe
                sandbox="allow-scripts"
                title={artifact.name}
                {...frameSource}
                className="min-h-0 w-full flex-1 rounded-sm border border-border bg-white"
                data-testid={`artifact-fullscreen-frame-${artifact.id}`}
              />
            </div>,
            document.body,
          )}
        </div>
      )}

      {kind === 'LINK' && (
        safeLinkUrl ? (
          <a
            href={safeLinkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm font-medium text-primary hover:bg-primary/10"
          >
            <ExternalLink aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{artifact.storageUri}</span>
          </a>
        ) : (
          <span className="flex items-center gap-2 rounded-md border border-border bg-muted/30 p-3 text-sm font-medium text-muted-foreground">
            <ExternalLink aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{artifact.storageUri}</span>
          </span>
        )
      )}

      {isTextual && (
        <div className="flex flex-col gap-2">
          <pre
            className="m-0 max-h-64 overflow-auto rounded-sm border border-border bg-muted/30 p-2 font-mono text-xs leading-[18px] whitespace-pre-wrap break-words text-muted-foreground"
            data-testid={`artifact-content-${artifact.id}`}
          >
            {prettyContent(artifact.inlineContent, kind) || 'No inline content; download the artifact to read it.'}
          </pre>
          <a
            href={contentUrl}
            download={artifact.name}
            className="inline-flex w-fit h-8 items-center gap-1.5 rounded-sm border border-border px-2.5 text-[13px] leading-5 font-medium text-foreground hover:bg-muted"
          >
            <Download aria-hidden="true" className="size-4" />
            Download
          </a>
        </div>
      )}
    </figure>
  );
}

export default ArtifactPreview;
