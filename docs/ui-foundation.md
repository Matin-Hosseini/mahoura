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

## MaHoura brand and entry experience

- `apps/web/app/brand-theme.css` is the dark-first semantic color source. Tailwind/shadcn theme
  variables and the cinema, chat, queue and call CSS Modules use the same palette. Keep screen
  blacks and translucent player overlays separate from decorative brand colors.
- `apps/web/public/logo.png` is the user-supplied original. The derived assets under `public/brand`
  retain its artwork and colors: a transparent 640px WebP lockup and a 256px PNG symbol. The
  Next.js file-convention icons use the symbol (16/32/48/64px ICO and 180px Apple icon on the midnight background).
- `BrandMark` provides the shared accessible home link; `BrandArtwork` is decorative because the
  adjacent text already identifies the product. All artwork is local, with explicit image sizes.
- `EntryShell`, `EntryCard` and `EntrySubmit` are reused for creation and invitations. Magic UI's
  Shine Border and Shimmer Button are used on entry surfaces; the empty screen also has a subtle
  Shine Border. The active cinema stays quiet. Existing
  reduced-motion CSS pauses the decorative loops.
- The room retains its upload, shared playback, call signaling and chat logic. The redesign changes
  presentation rather than permissions, APIs, storage or session handling.

Test the entry flow at desktop and mobile widths using `apps/web/e2e/brand.spec.ts`. The brand
unit tests also check local asset headers and contrast of the key semantic tokens. A logo derived
from a raster source is not an editable SVG; retain the original PNG for future brand work.

## Cinema room layout

The screen and queue occupy the main column; the companion column groups the call with chat.
Below 1000px, the screen, companion and queue stack in that order. On larger, taller screens
only the companion column sticks while scrolling. Chat messages have their own bounded scroll area.

Hide chat widens the cinema without leaving the call. Cinema focus (also the player's Theater mode
or T shortcut) hides chat and the playlist, while keeping the call controls available below the
screen. On sufficiently tall desktop screens the focused player is also constrained by viewport
height. The film, call and playlist stay mounted; local view changes send no playback or signaling
commands. Reopening chat from focus exits focus mode. Focus mode never disables a camera or mic:
use the explicit call controls to do so. Auto-next and ongoing uploads continue as usual.

The empty screen uses a slow Magic UI Shine Border, which is not rendered once a film is uploaded.
The active player retains its existing ambient effect and shared playback controls. The view state
is local to the current page; a reload restores the default layout.

Test view-state transitions with `pnpm --filter web test room-view` and use the watch-party and
private-call Playwright scenarios to check that changing views preserves media elements, drafts,
messages and the active call. These are browser scenarios, not covered by the API smoke test.

## Local player settings and subtitles

The gear button opens settings inside the player, including fullscreen. The skip interval can be
set to 5, 10, 15 or 30 seconds; actual skip commands still update shared playback. The captions
button (or C while the player is focused) toggles local subtitles, or opens settings if no file is loaded.
Each participant can select an SRT or WebVTT file up to 2 MiB (UTF-8 or BOM-marked UTF-16), adjust
caption size and move captions earlier/later in 0.5-second steps up to 30 seconds. Positive delay
shows captions later. Files are parsed in memory as plain text; no upload, external service, or
HTML rendering occurs. Basic inline formatting and WebVTT positioning are not retained.
Settings and subtitle files reset when a different media version is mounted or the page reloads.
Playback speed remains at 1× because the current room clock assumes that rate; changing it would
require a shared server-side playback-rate protocol.
