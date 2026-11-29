# Web UI foundation

The web application uses Tailwind CSS v4, shadcn/ui (Radix Nova), and local Magic UI components.
Existing watch-party features continue to use CSS Modules. The application uses local Geist fonts.

- `apps/web/components/ui` contains shadcn primitives and the imported Magic UI components.
- `apps/web/components/magicui` contains the registry's explicitly targeted striped pattern.
- `apps/web/app/globals.css` is the Tailwind entrypoint and imports `magicui-animations.css`.
- `apps/web/lib/utils.ts` exposes the shared `cn` helper.

The animation stylesheet keeps component-local variables in inline Tailwind theme definitions and
namespaces the keyframes to avoid conflicts with existing CSS. The pulsating button does not replace
Tailwind's built-in `animate-pulse`. CSS-based decorative loops are paused for reduced-motion users;
short ripple and accordion animations are disabled. Motion and canvas components still require
individual accessibility and browser checks when adopted in a screen.

When importing additional registry components, review dependencies and CSS changes before committing.
Do not overwrite existing components automatically: local versions have been adapted for this
repository's strict TypeScript and ESLint settings. Keep the lockfile in sync with dependency changes.

Run the animation regression test from the repository root:

```sh
pnpm --filter web test tests/magicui-animations.test.ts
```

Run `pnpm verify` before integrating changes. This checks compilation and tests, not the visual
behavior of every imported component. Verify selected effects in a real browser as part of each
screen redesign.
