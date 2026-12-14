import { useState } from 'react';
import { Code2, Download, ExternalLink, Eye } from 'lucide-react';
import { cn } from 'cn';
import { artifactContentUrl } from '../api/artifacts';
import type { WorkflowArtifact } from '../api/dynamicWorkflows';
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
  const kind = (artifact.kind || 'TEXT').toUpperCase();
  const contentUrl = artifactContentUrl(artifact.id);
  const size = formatSize(artifact.sizeBytes);
  const isSandboxed = kind === 'HTML' || kind === 'REPORT';
  const isTextual = kind === 'JSON' || kind === 'TEXT' || kind === 'FILE';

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
              className="m-0 max-h-64 overflow-auto rounded-sm border border-border bg-muted/30 p-2 font-mono text-xs leading-[18px] whitespace-pre-wrap break-words text-muted-foreground"
              data-testid={`artifact-source-${artifact.id}`}
            >
              {artifact.inlineContent ?? 'Source is not stored inline; open the artifact content to read it.'}
            </pre>
          ) : (
            <iframe
              sandbox="allow-scripts"
              title={artifact.name}
              {...(artifact.inlineContent
                ? { srcDoc: artifact.inlineContent }
                : { src: contentUrl })}
              className={cn('min-h-64 w-full rounded-sm border border-border bg-white', mediaClassName)}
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
        </div>
      )}

      {kind === 'LINK' && (
        <a
          href={artifact.storageUri}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm font-medium text-primary hover:bg-primary/10"
        >
          <ExternalLink aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 truncate">{artifact.storageUri}</span>
        </a>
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
