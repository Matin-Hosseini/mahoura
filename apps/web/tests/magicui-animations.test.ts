import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { compile } from 'tailwindcss';
import { describe, expect, it } from 'vitest';

const appDirectory = resolve(process.cwd(), 'app');
const stylesheet = readFileSync(resolve(appDirectory, 'magicui-animations.css'), 'utf8');

const animations = {
  'animate-gradient': 'magicui-gradient',
  'animate-shiny-text': 'magicui-shiny-text',
  'animate-aurora': 'magicui-aurora',
  'after:animate-line-shadow': 'magicui-line-shadow',
  'animate-marquee': 'magicui-marquee',
  'animate-marquee-vertical': 'magicui-marquee-vertical',
  'animate-meteor': 'magicui-meteor',
  'before:animate-background-position-spin': 'magicui-background-position-spin',
  'after:animate-background-position-spin': 'magicui-background-position-spin',
  'animate-orbit': 'magicui-orbit',
  'animate-magicui-pulse': 'magicui-pulse',
  'animate-pulse-ripple': 'magicui-pulse-ripple',
  'animate-rainbow': 'magicui-rainbow',
  'before:animate-rainbow': 'magicui-rainbow',
  'animate-ripple': 'magicui-ripple',
  'animate-rippling': 'magicui-rippling',
  'animate-shimmer-slide': 'magicui-shimmer-slide',
  'animate-spin-around': 'magicui-spin-around',
  'motion-safe:animate-shine': 'magicui-shine',
  'animate-blink-cursor': 'magicui-blink-cursor',
  'data-[state=open]:animate-magicui-accordion-down': 'magicui-accordion-down',
  'data-[state=closed]:animate-magicui-accordion-up': 'magicui-accordion-up',
};

describe('Magic UI animation styles', () => {
  it('loads the animation stylesheet from the application CSS entrypoint', () => {
    const globals = readFileSync(resolve(appDirectory, 'globals.css'), 'utf8');
    const imports: string[] = [];
    postcss.parse(globals).walkAtRules('import', (rule) => {
      imports.push(rule.params.replace(/['"]/g, ''));
    });
    expect(imports).toContain('./magicui-animations.css');
  });

  it('generates every animation utility, including the pseudo-element and state variants', async () => {
    const compiler = await compile(`${stylesheet}\n@tailwind utilities;`);
    const css = postcss.parse(compiler.build(Object.keys(animations)));
    const keyframes = new Set<string>();
    css.walkAtRules('keyframes', (rule) => {
      keyframes.add(rule.params);
    });

    for (const [candidate, name] of Object.entries(animations)) {
      const selector = `.${candidate.replace(/[^\w-]/g, '\\$&')}`;
      let hasAnimation = false;
      css.walkRules((rule) => {
        if (!rule.selector.includes(selector)) return;
        rule.walkDecls('animation', (declaration) => {
          if (declaration.value.startsWith(`${name} `)) hasAnimation = true;
        });
      });
      expect(hasAnimation, candidate).toBe(true);
      expect(keyframes.has(name), name).toBe(true);
    }
  });

  it('keeps the built-in Tailwind pulse name and supports reduced motion', () => {
    expect(stylesheet).not.toMatch(/--animate-pulse\s*:/);
    expect(stylesheet).not.toMatch(/@keyframes\s+pulse\s*\{/);
    const css = postcss.parse(stylesheet);
    let pausesOrbit = false;
    let disablesAccordion = false;
    css.walkAtRules('media', (media) => {
      if (media.params !== '(prefers-reduced-motion: reduce)') return;
      media.walkRules((rule) => {
        if (rule.selector.includes('.animate-orbit')) {
          rule.walkDecls('animation-play-state', (declaration) => {
            pausesOrbit = declaration.value === 'paused';
          });
        }
        if (rule.selector.includes('animate-magicui-accordion-down')) {
          rule.walkDecls('animation', (declaration) => {
            disablesAccordion = declaration.value === 'none';
          });
        }
      });
    });
    expect(pausesOrbit).toBe(true);
    expect(disablesAccordion).toBe(true);
  });
});
