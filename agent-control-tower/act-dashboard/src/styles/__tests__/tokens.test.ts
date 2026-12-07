import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const tokens = readFileSync('src/styles/tokens.css', 'utf8');
const index = readFileSync('src/styles/index.css', 'utf8');

describe('design tokens', () => {
  it('defines the shadcn variables in both themes', () => {
    for (const name of [
      '--background', '--foreground', '--card', '--popover',
      '--primary', '--secondary', '--muted', '--muted-foreground',
      '--accent', '--destructive', '--border', '--input', '--ring', '--radius',
    ]) {
      expect(tokens).toContain(`${name}:`);
    }
    expect(tokens).toMatch(/body\.light\s*\{/);
  });

  it('puts Tailwind in layers before legacy rules', () => {
    expect(index).toMatch(/@layer theme, base, components, utilities;/);
    expect(index.indexOf('@import "tailwindcss"')).toBeGreaterThan(0);
    expect(index.indexOf('@import "./tokens.css"')).toBeGreaterThan(
      index.indexOf('@import "tailwindcss"'),
    );
  });

  it('owns the C radius in tokens.css and retires the unlayered 8px root', () => {
    // tokens.css is the single owner: the legacy unlayered `:root` no longer
    // redeclares --radius, so the layered 6px value is the effective one.
    expect(tokens).toMatch(/--radius:\s*6px;/);
    const legacyRoot = index.match(/:root\s*\{[^}]*\}/);
    expect(legacyRoot).not.toBeNull();
    expect(legacyRoot?.[0]).not.toContain('--radius');
  });

  it('closes the accent seam: the semantic HSL triple is the only owner', () => {
    // The legacy unlayered solid `--accent` owner is retired, so the semantic
    // triple in tokens.css is what both themes and the Tailwind bridge read.
    const legacyRoot = index.match(/:root\s*\{[^}]*\}/);
    expect(legacyRoot?.[0]).not.toContain('--accent');
    // Exactly one bare reference remains: the bridge itself.
    expect(index.match(/var\(--accent\)/g) ?? []).toHaveLength(1);
    expect(index).toContain('--color-accent: hsl(var(--accent));');
    // The palette still defines the triple per theme (checked as tokens below);
    // here pin that index.css cannot feed a non-triple value into hsl().
    expect(index).not.toMatch(/--color-accent:\s*hsl\(#[0-9a-fA-F]/);
  });

  it('keeps the C palette as HSL triples and bridges the status surfaces', () => {
    // Hex review values live in the guideline, not in the token authority.
    expect(tokens).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    for (const name of [
      '--success-surface', '--warning-surface', '--destructive-surface',
      '--control-height',
    ]) {
      expect(tokens).toContain(`${name}:`);
    }
    expect(tokens).toContain('--control-height: 32px;');
    for (const name of ['success', 'warning', 'destructive']) {
      expect(index).toContain(`--color-${name}-surface: hsl(var(--${name}-surface));`);
    }
  });

  it('pins the C semantic palette as HSL triples in both themes', () => {
    const dark = tokens.match(/:root\s*\{([^}]*)\}/)?.[1] ?? '';
    const light = tokens.match(/body\.light\s*\{([^}]*)\}/)?.[1] ?? '';
    const palette: Record<string, [string, string]> = {
      '--background': ['222.9 14.3% 9.6%', '220 23.1% 97.5%'],
      '--foreground': ['228 20% 95%', '223.6 14.7% 14.7%'],
      '--card': ['222 14.7% 13.3%', '0 0% 100%'],
      '--primary': ['227 100% 82%', '225.2 79.9% 55.1%'],
      '--input': ['219 13% 52%', '215.5 9.7% 55.7%'],
      '--border': ['219 15.4% 25.5%', '216 19.2% 89.8%'],
      '--success-surface': ['155 26% 18%', '138 38% 95%'],
      '--warning-surface': ['36 20.4% 19.2%', '39.1 100% 95.5%'],
      '--destructive-surface': ['337 20% 21%', '356 100% 97%'],
    };
    for (const [name, [darkValue, lightValue]] of Object.entries(palette)) {
      expect(dark).toContain(`${name}: ${darkValue};`);
      expect(light).toContain(`${name}: ${lightValue};`);
    }
  });

  it('uses explicit C radius roles instead of a multiplicative scale', () => {
    const roles: Record<string, string> = {
      sm: '4px', md: '4px', lg: '6px', xl: '10px',
      '2xl': '10px', '3xl': '10px', '4xl': '10px',
    };
    for (const [name, value] of Object.entries(roles)) {
      expect(index).toContain(`--radius-${name}: ${value};`);
    }
    expect(index).not.toContain('calc(var(--radius) *');
  });

  it('applies dark utilities by default and turns them off in light mode', () => {
    // The app toggles `body.light`; `.dark` is never set, so a `.dark`-based
    // variant would be dead code.
    expect(index).toContain('@custom-variant dark (&:where(body:not(.light) *));');
    expect(index).not.toContain('@custom-variant dark (&:is(.dark *));');
  });
});
