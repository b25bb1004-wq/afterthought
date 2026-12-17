---
world: calm-single-column
pinned_by: operator, 2026-12-10 ("Calm single column": one centred note, list in Ctrl+K and a slim drawer, comes to mind as soft chips under the note; warm paper, ink, one coral accent; current, not retro)
replaces: Living constellation (2026-12-10, rejected: "too complicated, represents very old systems") and Apple Liquid Glass (2026-12-05)
mode: operate
---

# Afterthought design: Calm single column

## Thesis
One thing on screen: the note you are reading. Everything else is one keystroke away. What comes to mind sits right under the note as a short row of chips, so the product's one idea is visible without any chrome. Reference craft level: Things 3, Bear, iA Writer, Linear's settings pages. Modern sans only; no serif, no skeuomorphism, no glass, no gradients, no star fields. The graph view is the one exception: it is a dark note galaxy (operator, 2026-12-17), specified under Graph view below.

## Layout
- **Top bar** (52 px, no border, background = ground): left a drawer toggle (icon) and the word "Afterthought" (Geist 600, 15 px); centre a search trigger that looks like a quiet input ("Search or jump to..." + Ctrl+K), opening the existing palette; right a "New" button (accent fill) and a kebab menu (Import folder, Re-sync, Connect AI, Graph view).
- **Drawer** (left, 300 px, closed by default; Ctrl+\ or the toggle; overlays content below 1100 px, pushes content at 1100 px and wider; remembers its state): filter input, search mode segmented control (Keyword / Meaning / Hybrid, existing behaviour and tooltips), Recent list (title + "2h ago . 9 uses"), footer stats in Geist Mono.
- **Main column**: centred, max-width 680 px, padding 48 px top. Order:
  1. Session trail as one quiet line ("This session: Tea -> Jaipur -> Budget", 13 px, secondary), only when it has 2+ items.
  2. Title: Geist 600, 34 px, tracking -0.02em, line-height 1.15. Meta line under it (13 px, secondary, Geist Mono for numbers). Edit and Delete as icon buttons to the right of the meta line, always visible, quiet until hover.
  3. Body: 17 px, line-height 1.65, measure 62-70ch. Wikilinks in accent text colour with a 1px underline offset 3px.
  4. **Comes to mind**: heading "Comes to mind" (15 px, 600) then a wrapping row of chips. Chip = title (14 px, 500) + short reason after a dot ("used together 6x", "linked", "via Git co-change", "matches search"). Activation is the chip's tint strength (4 steps of the accent soft tint), not a bar. Hover shows a dismiss x; click opens the note (a use). Max 8 chips, "Show more" for the rest.
  5. **Connections**: a collapsed disclosure "Connections (3)" with the existing rows, Linked / Learned labels, unlink, and "Add link".
- **Graph view** (operator, 2026-12-17: a dark 3D note galaxy; it replaces the earlier ink-on-paper graph, so keep it): a full-window view from the menu, drawn on one canvas by `app/src/main.ts` with the math in `app/src/galaxy.ts`.
  - Always dark, in light mode too, with its own fixed palette: ground #08080A, cream ink #EDE7DA, dim text #A29C91, gold dust #E2C58F, coral #FF7A5C for the open note. Grey nebula only, no purple.
  - Centre: a thin wireframe globe under the title "Afterthought" in Instrument Serif italic, then "MEMORY GRAPH" and "N NOTES · M LINKS" in letterspaced Geist Mono caps.
  - Notes are stars on 3 to 4 tilted orbit rings (4 above 36 notes), with bands of gold dust along the rings. The most-linked notes take the inner ring. The layout is seeded by note id, so it never shuffles.
  - One hub (hovered, keyboard-focused, searched, the focus note in "Around this note", else the most-linked note) shoots warm rays to its linked notes and labels them; every other link is a faint line. A black card beside the hub shows its title and "N USES · M LINKS".
  - Top: the scope control (Around this note / Most used) and the meta line at left, "Search notes" in the centre (/ focuses it, Enter turns the camera to the first match), zoom, Fit and Done at right. Footer: "Every note a node. Every link a line." over the key hints.
  - Drag orbits, wheel zooms, click opens a note (a use), Shift+click recentres, F fits, Esc exits. Keyboard users reach every note through a visually hidden list of buttons; focusing one lights its star with a coral ring.
  - It moves constantly (operator, later on 2026-12-17, replacing the earlier no-loop rule): the galaxy turns about once every three minutes, far stars twinkle, and the hub glow breathes. To spare the battery, the loop runs at most 30 frames a second, pauses its turn while a star is hovered or focused, and stops while the view or window is hidden. Under reduced motion it stays still and camera moves are instant. The nebula and far stars are painted once per resize; labels and the card reuse their elements, so a frame does no layout work.
- **Empty state** (no notes): centred in the column, "Your memory is empty." (22 px, 600), one line of help, buttons Import folder (accent) and New memory.
- Remove the sky entirely (delete `app/src/sky.ts` and `app/tests/sky.test.mjs`) and the right-hand Comes to mind panel.

## Palette (follows the OS)
Light, "paper": ground #FAF8F5, surface (chips, inputs, drawer) #F2EFEA, hairline #E6E1D9, ink #1C1B1A (16.2:1), secondary #6B665F (5.4:1), accent text/links #B8402A (5.2:1), accent fill #C2412A with white text (5.1:1), accent soft tint #FBE4DC with text #8F2F1C (6.7:1), focus ring 2px #E8553D offset 2px, danger #B42318.
Dark, "charcoal": ground #161514, surface #1F1E1C, hairline #2E2C29, ink #EDEAE4 (15.2:1), secondary #A39D94 (6.8:1), accent text #FF7A5C (7.1:1), accent fill #FF7A5C with text #161514 (7.1:1), soft tint #3A211B with text #FFB4A1 (8.7:1), focus ring 2px #FF7A5C.
Theme the selection (accent soft tint), caret (accent), thin scrollbars (hairline thumb), and focus rings. No purple, no gradients, no shadows except one soft one on the palette and drawer overlay (0 12px 32px rgb(0 0 0 / 0.12)).

## Type
Geist (already self-hosted in app/src/fonts.css) for everything; Geist Mono for numbers, counts and shortcuts. Instrument Serif italic is used only for the graph view's title; nothing else uses a serif.

## Motion (one authored moment)
When a note opens, its Comes to mind chips slide up 6 px and fade in, staggered 30 ms, 240 ms, cubic-bezier(0.16, 1, 0.3, 1). A learned event pulses the matching chip's ring in the accent once (600 ms). Everything else is instant or a 120 ms colour fade. Reduced motion: no slide, no pulse. No animation loops at all, so idle CPU is 0. The graph view is the one exception: it moves constantly (see Graph view).

## Craft bar
8 px spacing grid, radii 10 (inputs, buttons), 999 (chips), 14 (palette, drawer). Every control keyboard reachable with a visible focus ring. Loading (quiet skeleton lines in the column) and error states (one sentence + Retry) for note load and search.
