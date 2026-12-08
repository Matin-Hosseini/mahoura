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

- `apps/web/app/brand-theme.css` is the dark-first semantic color source. The room uses the
  Velvet Crimson Cinema palette: `#161215` canvas, `#1F1A1D` lounge surface, `#2D292C` raised
  controls, `#E11D48` primary actions, `#FFB3B6` rose text and `#FFB95F` projector-amber cues.
  Text and focus colors are checked for contrast by `apps/web/tests/brand-theme.test.ts`.
- Tailwind/shadcn theme variables and the cinema, chat, queue and call CSS Modules share those
  semantic tokens. The screen uses the recessed `#110D10` surface; avoid pure-black panels,
  heavy stacked card shadows and high-contrast borders around every component.
- Outfit is used for display headings, Hanken Grotesk for interface copy and Reddit Mono for
  playback timecodes, with the locally hosted Geist files as fallbacks. Display headings use tighter
  tracking and a stronger weight; metadata remains compact and tabular playback values stay
  readable at narrow widths.
- `apps/web/public/logo.png` is the user-supplied original. The derived assets under `public/brand`
  retain its artwork and colors: a transparent 640px WebP lockup and a 256px PNG symbol. The
  Next.js file-convention icons use the symbol (16/32/48/64px ICO and 180px Apple icon on the
  midnight background).
- `BrandMark` provides the shared accessible home link; `BrandArtwork` is decorative because the
  adjacent text already identifies the product. All artwork is local, with explicit image sizes.
- `EntryShell`, `EntryCard` and `EntrySubmit` are reused for creation and invitations. Magic UI's
  Shine Border and Shimmer Button are used on entry surfaces; the empty screen also has a subtle
  Shine Border. The active cinema stays quiet. Existing reduced-motion CSS pauses decorative loops.
- The room retains its upload, shared playback, call signaling and chat logic. The redesign changes
  presentation rather than permissions, APIs, storage or session handling. Microphone and camera
  permission is requested only when a participant explicitly enables that device.

Test the entry flow at desktop and mobile widths using `apps/web/e2e/brand.spec.ts`. The brand
unit tests also check local asset headers and contrast of the key semantic tokens. A logo derived
from a raster source is not an editable SVG; retain the original PNG for future brand work.

## Cinema room layout

- The desktop room uses an asymmetric split: the cinema player and a unified Now Showing / Up Next
  section occupy the wide main column; Live Lounge and Room Chat share a narrower companion rail.
- The film shelf combines film details and queue actions in one restrained surface. Queue entries
  are rows with quiet separators, not a stack of elevated cards. The companion rail uses tonal
  layering and dividers rather than separate heavy card containers.
- Live Lounge shows both participants from the beginning of the room. Microphone, camera and partner
  audio controls remain available to both host and guest; no separate call-start step is required.
  Device capture remains opt-in and happens only after the participant selects a mic or camera.
- Below 1000px, the cinema and film shelf stack above the companion rail. A compact fixed bottom
  toolbar provides Cinema, Playlist, Chat and (for the host) Invite shortcuts, with safe-area spacing
  for mobile devices. The desktop layout does not show the bottom toolbar.
- The chat message list has its own bounded scroll area. Room actions, queue operations, uploads,
  chat, reactions and call signaling remain connected to their existing application logic.
- Buttons use short tactile feedback and ripple treatment. Focus rings remain visible, and motion
  is reduced when the operating system requests reduced motion.

Test the room layout at mobile widths with `apps/web/e2e/room-layout.spec.ts`. Use the watch-party
and private-call Playwright scenarios to check that room navigation and responsive layout do not
interrupt media elements, drafts, messages or the active call. These are browser scenarios, not
covered by the API smoke test.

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
