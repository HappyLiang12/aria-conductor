import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ArtifactPreview } from '../ArtifactPreview';
import type { WorkflowArtifact } from '../../api/dynamicWorkflows';

vi.mock('../../api/artifacts', () => ({
  getArtifact: vi.fn(),
  artifactContentUrl: (id: string) => `/api/v1/artifacts/${id}/content`,
}));

function artifact(overrides: Partial<WorkflowArtifact>): WorkflowArtifact {
  return {
    id: 'art-1',
    workflowRunId: 'run-1',
    nodeRunId: 'node-run-1',
    name: 'artifact',
    kind: 'TEXT',
    mimeType: null,
    storageUri: 'inline://artifact',
    inlineContent: null,
    sizeBytes: null,
    metadataJson: null,
    createdAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

describe('ArtifactPreview', () => {
  it('streams IMAGE artifacts from the content endpoint', () => {
    render(<ArtifactPreview artifact={artifact({ kind: 'IMAGE', name: 'chart.png', mimeType: 'image/png' })} />);

    const image = screen.getByRole('img', { name: 'chart.png' });
    expect(image).toHaveAttribute('src', '/api/v1/artifacts/art-1/content');
    expect(screen.getByTestId('artifact-preview-art-1')).toHaveAttribute('data-artifact-kind', 'IMAGE');
  });

  it('renders VIDEO artifacts with metadata preloading', () => {
    render(<ArtifactPreview artifact={artifact({ kind: 'VIDEO', name: 'demo.mp4' })} />);

    const video = screen.getByLabelText('demo.mp4');
    expect(video.tagName).toBe('VIDEO');
    expect(video).toHaveAttribute('controls');
    expect(video).toHaveAttribute('preload', 'metadata');
    expect(video).toHaveAttribute('src', '/api/v1/artifacts/art-1/content');
  });

  it('sandboxes inline HTML and toggles to the source view', async () => {
    const html = '<html><body><h1>Report</h1></body></html>';
    render(<ArtifactPreview artifact={artifact({ kind: 'HTML', name: 'report.html', inlineContent: html })} />);

    const frame = screen.getByTestId('artifact-frame-art-1');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame).toHaveAttribute('srcdoc', html);

    await userEvent.click(screen.getByRole('button', { name: 'View source' }));
    expect(screen.queryByTestId('artifact-frame-art-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('artifact-source-art-1')).toHaveTextContent('Report');
    expect(screen.getByRole('button', { name: 'Preview' })).toBeInTheDocument();
  });

  it('loads file-backed HTML from the content URL when no inline copy exists', () => {
    render(<ArtifactPreview artifact={artifact({ kind: 'REPORT', name: 'brief.html' })} />);

    const frame = screen.getByTestId('artifact-frame-art-1');
    expect(frame).toHaveAttribute('src', '/api/v1/artifacts/art-1/content');
    expect(frame).not.toHaveAttribute('srcdoc');
    expect(screen.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute(
      'href',
      '/api/v1/artifacts/art-1/content',
    );
  });

  it('renders LINK artifacts as an external card', () => {
    render(<ArtifactPreview artifact={artifact({
      kind: 'LINK',
      name: 'Deployment',
      storageUri: 'https://example.test/deploy/42',
    })} />);

    const link = screen.getByRole('link', { name: /example\.test\/deploy\/42/ });
    expect(link).toHaveAttribute('href', 'https://example.test/deploy/42');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
  ])('renders an unsafe LINK scheme %s as plain text without an anchor', (storageUri) => {
    const { container } = render(<ArtifactPreview artifact={artifact({
      kind: 'LINK',
      name: 'Unsafe',
      storageUri,
    })} />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(container.querySelector('a')).toBeNull();
    expect(screen.getByText(storageUri)).toBeInTheDocument();
  });

  it('pretty-prints JSON and offers a download of the raw bytes', () => {
    render(<ArtifactPreview artifact={artifact({
      kind: 'JSON',
      name: 'result.json',
      inlineContent: '{"ok":true,"count":2}',
    })} />);

    expect(screen.getByTestId('artifact-content-art-1')).toHaveTextContent('"count": 2');
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      '/api/v1/artifacts/art-1/content',
    );
  });

  it('shows a placeholder when a text artifact has no inline content', () => {
    render(<ArtifactPreview artifact={artifact({ kind: 'TEXT', name: 'notes.txt' })} />);
    expect(screen.getByTestId('artifact-content-art-1')).toHaveTextContent('No inline content');
  });

  it('expands sandboxed HTML to full height and opens a fullscreen preview', async () => {
    const html = '<html><body><h1>QA Verdict</h1><p>PASS</p></body></html>';
    render(<ArtifactPreview artifact={artifact({ kind: 'REPORT', name: 'qa.html', inlineContent: html })} />);

    const frame = screen.getByTestId('artifact-frame-art-1');
    expect(frame.className).not.toContain('h-[460px]');

    await userEvent.click(screen.getByRole('button', { name: 'Expand full height' }));
    expect(screen.getByTestId('artifact-frame-art-1').className).toContain('h-[460px]');
    expect(screen.getByRole('button', { name: 'Collapse preview' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
    expect(screen.getByTestId('artifact-fullscreen-art-1')).toBeInTheDocument();
    expect(screen.getByTestId('artifact-fullscreen-frame-art-1')).toHaveAttribute('srcdoc', html);

    await userEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    expect(screen.queryByTestId('artifact-fullscreen-art-1')).not.toBeInTheDocument();
  });

  it('moves focus to Exit fullscreen, closes on Escape and restores focus to the trigger', async () => {
    render(<ArtifactPreview artifact={artifact({ kind: 'REPORT', name: 'qa.html', inlineContent: '<p>QA</p>' })} />);

    const trigger = screen.getByRole('button', { name: 'Fullscreen' });
    await userEvent.click(trigger);

    expect(screen.getByTestId('artifact-fullscreen-art-1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('artifact-fullscreen-art-1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fullscreen' })).toHaveFocus();
  });

  it('restores focus to the Fullscreen trigger after clicking Exit fullscreen', async () => {
    render(<ArtifactPreview artifact={artifact({ kind: 'REPORT', name: 'qa.html', inlineContent: '<p>QA</p>' })} />);

    await userEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
    expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    expect(screen.queryByTestId('artifact-fullscreen-art-1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fullscreen' })).toHaveFocus();
  });
});
