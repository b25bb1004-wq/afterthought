---
world: living-constellation
pinned_by: operator, 2026-12-10 ("Living constellation": notes as a live star field, the open note on a sheet over it, a star lights up and pulses toward the note when it comes to mind)
replaces: Apple Liquid Glass (2026-12-05), operator found it ugly
mode: operate
---

# Afterthought design: Living constellation

## Thesis
Memory as a night sky you navigate. Every note is a star; the ones that come to mind are the ones that light up. The shell stays a normal, fast notes tool; the sky is the one signature.

## Shell (standard, never costumed)
- Left rail (280 px): search input (Ctrl+K palette stays), search-mode segmented control (Keyword / Meaning / Hybrid; Meaning and Hybrid disabled with a tooltip when the backend reports no model), Recent list, footer stats.
- Workspace (rest of the window): the **sky** fills it edge to edge. The open note sits on a **sheet** floating over the sky, left-centre, max 720 px wide, readable measure 65-72ch.
- Right: **Comes to mind** list (320 px), a plain accessible list of suggestions with reason chips and activation as a thin bar, synced with the stars (hover either highlights both).
- Graph view, palette, import, connect-AI, edit, delete, link/unlink, session trail: all existing functions stay, restyled.

## Palette (dark = "night", light = "star atlas"; follows the OS)
- Night: ground #060A14 (ink navy, never pure black), sky gradient to #0B1426 at the top; sheet #0E1626 at 92% with a 1px #1E2A44 border; text #E8EEF9, secondary #9AA8C2 (on ground, 7:1+ and 4.8:1); hairlines #1C2740.
- Starlight accent (the learned/active colour): #F2B84B (amber). Linked edges: #8FB7FF (ice blue). Via / two-hop: #6E7FA3. Danger: #FF6B6B. Focus ring: 2px #F2B84B, 2px offset.
- Star atlas (light): ground #F4F1E8 (chart paper), sheet #FFFDF7, ink #0E1A33, secondary #4A5878, hairlines #D9D2BF; stars drawn as ink dots, learned accent #B0700A, linked #2B5FB8.
- No purple, no gradient text, no glass blur as decoration. The sheet may use one backdrop blur (12px) over the sky because it is the specific effect of a card held over the sky; reduced transparency makes it opaque.

## Type
- UI and body: Geist (self-hosted, app/src/fonts.css), 14 px UI, 16 px body, line-height 1.6.
- Note titles and the empty-state line: Instrument Serif, 40-44 px title, regular; italic for the "comes to mind" heading only.
- Numbers, counts, ids, shortcuts: Geist Mono, tabular.

## Signature move: the sky
- A canvas behind the sheet. Background: a sparse, deterministic star dust (seeded, ~180 points, 0.5-1.2 px, 10-35% opacity), static.
- Memory stars: the open note plus up to 12 related notes (from recall/neighbors) are placed around the sheet's right and outer edges with a deterministic layout (reuse graph.ts layout, seeded by id). Star size 3-9 px by activation; label in Geist 12 px beside each star.
- Filaments: thin curves (1px) from each related star to the open note's anchor point at the sheet edge. Linked = ice blue, learned = amber, via = muted.
- The one authored moment: when a note opens (or comes-to-mind refreshes), filaments draw in (stroke-dash, 500 ms, exponential ease-out, staggered 40 ms by rank) and a single light pulse travels each filament toward the sheet once. When a learned link strengthens (the existing "learned" toast event), that filament glows amber for 900 ms.
- Idle: stars twinkle very slowly (opacity +-15%, 4-7 s periods); the loop stops when the window is hidden or idle for 20 s. Idle CPU must stay under 2% of a core.
- Click a star = open that note (the sky pans 300 ms toward it). Stars are also reachable from the Comes to mind list (keyboard), so the sky is never the only path.
- Reduced motion: no draw-in, no pulse, no twinkle; static sky. Reduced transparency: opaque sheet.

## Craft bar
Linear / Raycast level precision in the shell: 8 px grid, consistent radii (sheet 16, controls 8, chips 999), themed scrollbars, selection colour, caret colour, focus rings, empty states (no notes yet: a single star and the line "Your first note will be the first star." with Import and New buttons), loading and error states.
