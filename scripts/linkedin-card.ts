#!/usr/bin/env bun
/**
 * Branded 1200x627 LinkedIn Social Card Generator (ImageMagick 7)
 *
 * Renders sharp, zero-browser, dark-mode Cyber Scotland Connect PNG cards
 * matching the site's design tokens (#21203a, #382b5c, #56548c, #895294,
 * #bdaccf, #6fb7e6) and compositing `public/branding/logo-white-horizontal.png`.
 *
 * Uses `execFileSync` with argument arrays only (no shell interpolation).
 */

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

export interface CardEventRow {
  dateLabel: string;
  title: string;
  meta: string;
}

export interface LinkedinCardInput {
  stream: 'csc' | 'partners' | 'community' | 'evergreen';
  eyebrow: string;
  headline: string;
  subline?: string;
  rows: CardEventRow[];
  overflowNote?: string;
  footerRight?: string;
  outputPath: string;
}

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 627;

const STREAM_ACCENTS: Record<
  LinkedinCardInput['stream'],
  { primary: string; secondary: string; pillBg: string; pillText: string }
> = {
  csc: {
    primary: '#6fb7e6',
    secondary: '#895294',
    pillBg: '#2b3e5e',
    pillText: '#a8d8f5',
  },
  partners: {
    primary: '#895294',
    secondary: '#6fb7e6',
    pillBg: '#462a52',
    pillText: '#e4c2eb',
  },
  community: {
    primary: '#6fb7e6',
    secondary: '#56548c',
    pillBg: '#263a54',
    pillText: '#a8d8f5',
  },
  evergreen: {
    primary: '#bdaccf',
    secondary: '#895294',
    pillBg: '#382b5c',
    pillText: '#e2d6f0',
  },
};

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
      continue;
    }
    if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (lines.length < maxLines && current) {
    lines.push(current);
  }
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    const last = lines[maxLines - 1];
    lines[maxLines - 1] =
      last.length > maxChars - 1 ? `${last.slice(0, maxChars - 1).trim()}…` : `${last}…`;
  }
  return lines;
}

function truncate(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = slice.lastIndexOf(' ');
  const clipped = lastSpace > Math.floor(maxChars * 0.45) ? slice.slice(0, lastSpace) : slice;
  return `${clipped.replace(/[\s—–:,·-]+$/, '').trim()}…`;
}

function findMagickBinary(): string | null {
  const candidates = ['/opt/homebrew/bin/magick', '/usr/local/bin/magick', 'magick'];
  for (const bin of candidates) {
    if (bin.startsWith('/')) {
      if (fs.existsSync(bin)) return bin;
    } else {
      try {
        execFileSync('which', [bin], { stdio: 'ignore' });
        return bin;
      } catch {
        // continue
      }
    }
  }
  return null;
}

function findFontFile(): string | null {
  const candidates = [
    '/System/Library/Fonts/HelveticaNeue.ttc',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/System/Library/Fonts/SFNS.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  ];
  for (const f of candidates) {
    if (fs.existsSync(f)) return f;
  }
  return null;
}

/**
 * Generates a 1200x627 PNG card and returns its absolute path, or `null` if ImageMagick
 * is unavailable on the host.
 */
export function renderLinkedinCardPng(input: LinkedinCardInput): string | null {
  const magick = findMagickBinary();
  if (!magick) return null;

  const accent = STREAM_ACCENTS[input.stream];
  const font = findFontFile();
  const logoPath = path.join(process.cwd(), 'public/branding/logo-white-horizontal.png');
  const hasLogo = fs.existsSync(logoPath);

  fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });

  const args: string[] = [
    '-size',
    `${CARD_WIDTH}x${CARD_HEIGHT}`,
    'gradient:#21203a-#161529',
    // Subtle decorative geometric glow shapes
    '-fill',
    'rgba(111,183,230,0.08)',
    '-draw',
    `circle 1090,110 1260,110`,
    '-fill',
    'rgba(137,82,148,0.12)',
    '-draw',
    `circle 1060,560 1260,560`,
    // Left brand accent stripe
    '-fill',
    accent.primary,
    '-draw',
    `rectangle 0,0 14,${CARD_HEIGHT}`,
    // Top thin accent line
    '-fill',
    accent.secondary,
    '-draw',
    `rectangle 14,0 ${CARD_WIDTH},6`,
    // Footer divider line
    '-fill',
    '#3e3c66',
    '-draw',
    `rectangle 64,554 1136,556`,
    // Eyebrow pill
    '-fill',
    accent.pillBg,
    '-stroke',
    accent.primary,
    '-strokewidth',
    '2',
    '-draw',
    `roundrectangle 64,116 ${Math.min(64 + input.eyebrow.length * 10.5 + 42, 620)},156 18,18`,
    '-stroke',
    'none',
  ];

  if (font) {
    args.push('-font', font);
  }

  // Fallback wordmark if logo PNG is missing
  if (!hasLogo) {
    args.push(
      '-fill',
      '#ffffff',
      '-pointsize',
      '26',
      '-annotate',
      '+64+74',
      'Cyber Scotland Connect'
    );
  }

  // Eyebrow text
  args.push(
    '-fill',
    accent.pillText,
    '-pointsize',
    '17',
    '-annotate',
    '+86+142',
    input.eyebrow.toUpperCase()
  );

  // Headline (1–2 wrapped lines)
  const headlineLines = wrapLines(input.headline, 36, 2);
  const headlineStartY = 224;
  headlineLines.forEach((line, idx) => {
    args.push(
      '-fill',
      '#ffffff',
      '-pointsize',
      '46',
      '-annotate',
      `+64+${headlineStartY + idx * 56}`,
      line
    );
  });

  // Subline (optional)
  const afterHeadlineY = headlineStartY + headlineLines.length * 56;
  let rowsStartY = afterHeadlineY + 18;
  if (input.subline) {
    const subLines = wrapLines(input.subline, 74, 2);
    subLines.forEach((line, idx) => {
      args.push(
        '-fill',
        '#bdaccf',
        '-pointsize',
        '22',
        '-annotate',
        `+64+${afterHeadlineY + 6 + idx * 30}`,
        line
      );
    });
    rowsStartY = afterHeadlineY + 20 + subLines.length * 30;
  }

  // Up to 5 structured event/talk rows (or 4 rows + 1 overflow note row)
  const hasOverflow = Boolean(input.overflowNote && input.overflowNote.trim());
  const maxEventRows = hasOverflow ? Math.min(input.rows.length, 4) : Math.min(input.rows.length, 5);
  const totalSlots = maxEventRows + (hasOverflow ? 1 : 0);
  if (totalSlots > 0) {
    const compact = totalSlots >= 5;
    const rowGap = compact ? 44 : 52;
    const rowHeight = compact ? 36 : 42;
    const textOffsetY = compact ? 24 : 27;
    const dotOffsetY = compact ? 18 : 21;
    const dateFontSize = compact ? '16' : '17';
    const titleFontSize = compact ? '16' : '18';
    const metaFontSize = compact ? '15' : '16';
    const titleMaxChars = compact ? 50 : 54;
    const clampedStartY = Math.min(
      Math.max(rowsStartY, compact ? 310 : 316),
      542 - totalSlots * rowGap
    );

    for (let i = 0; i < maxEventRows; i++) {
      const row = input.rows[i];
      const yTop = clampedStartY + i * rowGap;
      const yBot = yTop + rowHeight;
      args.push(
        '-fill',
        'rgba(42,41,72,0.92)',
        '-stroke',
        '#3e3c66',
        '-strokewidth',
        '1',
        '-draw',
        `roundrectangle 64,${yTop} 1136,${yBot} 8,8`,
        '-stroke',
        'none',
        // Small cyan/pink dot indicator
        '-fill',
        i % 2 === 0 ? accent.primary : accent.secondary,
        '-draw',
        `circle 86,${yTop + dotOffsetY} 91,${yTop + dotOffsetY}`,
        // Date/label column
        '-fill',
        '#a8d8f5',
        '-pointsize',
        dateFontSize,
        '-annotate',
        `+104+${yTop + textOffsetY}`,
        truncate(row.dateLabel, 18),
        // Title column
        '-fill',
        '#ffffff',
        '-pointsize',
        titleFontSize,
        '-annotate',
        `+284+${yTop + textOffsetY}`,
        truncate(row.title, titleMaxChars),
        // Meta column (right-ish)
        '-fill',
        '#bdaccf',
        '-pointsize',
        metaFontSize,
        '-annotate',
        `+930+${yTop + textOffsetY}`,
        truncate(row.meta, 20)
      );
    }

    if (hasOverflow) {
      const yTop = clampedStartY + maxEventRows * rowGap;
      const yBot = yTop + rowHeight;
      args.push(
        '-fill',
        'rgba(42,41,72,0.52)',
        '-stroke',
        '#3e3c66',
        '-strokewidth',
        '1',
        '-draw',
        `roundrectangle 64,${yTop} 1136,${yBot} 8,8`,
        '-stroke',
        'none',
        '-fill',
        accent.primary,
        '-pointsize',
        metaFontSize,
        '-annotate',
        `+104+${yTop + textOffsetY}`,
        truncate(input.overflowNote!.trim(), 78)
      );
    }
  }

  // Footer
  args.push(
    '-fill',
    '#8c89b0',
    '-pointsize',
    '17',
    '-annotate',
    '+64+592',
    'cyberscotlandconnect.com  ·  Free, practitioner-led, zero sales pitches',
    '-fill',
    accent.primary,
    '-pointsize',
    '17',
    '-annotate',
    '+918+592',
    truncate(input.footerRight || '#CyberScotlandConnect', 26)
  );

  // Composite white horizontal CSC logo in top-left if present
  if (hasLogo) {
    args.push(
      '(',
      logoPath,
      '-resize',
      'x46',
      ')',
      '-gravity',
      'NorthWest',
      '-geometry',
      '+64+42',
      '-composite'
    );
  }

  args.push(input.outputPath);

  try {
    execFileSync(magick, args, { stdio: 'pipe' });
    return input.outputPath;
  } catch (err) {
    console.warn(`⚠️  [CARD] Failed to render PNG card with ImageMagick:`, err);
    return null;
  }
}
