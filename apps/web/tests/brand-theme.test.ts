import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(resolve(process.cwd(), file));

function luminance(hex: string) {
  const rgb = [1, 3, 5].map((index) => {
    const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const [red = 0, green = 0, blue = 0] = rgb;
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function contrast(first: string, second: string) {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe('MaHoura brand foundation', () => {
  it('loads one shared theme with readable text, controls and focus colors', () => {
    expect(read('app/globals.css').toString()).toContain("@import './brand-theme.css';");
    const values = new Map<string, string>();
    postcss.parse(read('app/brand-theme.css').toString()).walkDecls((declaration) => {
      values.set(declaration.prop, declaration.value);
    });
    const color = (name: string) => {
      const value = values.get(`--brand-${name}`);
      if (!value || !/^#[\da-f]{6}$/i.test(value)) throw new Error(`Missing color ${name}`);
      return value;
    };
    for (const surface of ['bg', 'surface', 'raised']) {
      expect(contrast(color('text'), color(surface))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('muted'), color(surface))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('focus'), color(surface))).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(color('accent'), color('accent-ink'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color('accent-strong'), color('on-accent-strong'))).toBeGreaterThanOrEqual(4.5);
    expect(color('bg')).toBe('#161215');
    expect(color('surface')).toBe('#1f1a1d');
    expect(color('raised')).toBe('#2d292c');
    expect(values.get('--primary')).toBe('var(--brand-accent)');
  });

  it('ships local logo files and multi-resolution browser icons', () => {
    const symbol = read('public/brand/symbol.png');
    expect(symbol.subarray(1, 4).toString()).toBe('PNG');
    expect(symbol.readUInt32BE(16)).toBe(256);
    expect(symbol.readUInt32BE(20)).toBe(256);
    const logo = read('public/brand/logo.webp');
    expect(logo.subarray(8, 12).toString()).toBe('WEBP');
    const favicon = read('app/favicon.ico');
    expect(favicon.readUInt16LE(2)).toBe(1);
    expect(favicon.readUInt16LE(4)).toBeGreaterThanOrEqual(3);
    const apple = read('app/apple-icon.png');
    expect(apple.readUInt32BE(16)).toBe(180);
    expect(apple.readUInt32BE(20)).toBe(180);
  });
});
