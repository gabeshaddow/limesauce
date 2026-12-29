# LimeSauce design spec

One set of rules for every page. Apple's Human Interface Guidelines are the base. Fluent 2, Carbon, Material 3,
Ant Design and Atlassian fill in the numbers Apple does not publish (it has no spacing scale and no breakpoints).
Where two systems disagree, Apple wins; where Apple is silent, the value most of the others share wins.

The values live in `renderer2/src/design/tokens.css`. `renderer2/tests/design-scale.test.ts` fails when a page uses a
value that is not in this file.

## 1. Spacing: one scale

`2 4 8 12 16 24 32 40 48 64` px. Nothing in between: no 6, 10, 14, 18, 20 or 28.

| Step | Use |
|---|---|
| 2 | Hairline gaps: chips, stacked label and hint, segmented tracks |
| 4 | Inside a small control, icon beside caption text |
| 8 | Icon beside text, buttons in a row, title to its line, label to field, dense picture grids |
| 12 | Side padding of a control, rows in a list, icon chip to its text |
| 16 | Card padding, grid gutter between cards and between form columns |
| 24 | Between sections, window margin, dialog padding |
| 32 to 64 | Big breaks: end of a page, empty space around a hero |

- Closer means related. The gap inside a group is always smaller than the gap around it.
- The parent sets the gap (`gap`, `space-y`). A component does not carry outer margins.
- A value never changes with the window. At a breakpoint, move to another step.
- Layout sizes (a panel's width, room kept free under a floating bar) are sizes, not spacing, and may be any multiple of 4.

From: Carbon's scale, unchanged. Every step is also in Fluent, Ant and Atlassian, so nothing is mixed.

## 2. Type

Body is 13 px, the macOS default. Line heights sit on the 4 px grid.

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `text-micro` | 11 / 16 | 600 | Capital labels, count badges, marks on pictures, chart axes. Never a sentence |
| `text-caption` | 12 / 16 | 400 | Hints, metadata, small buttons. The smallest size for reading |
| `text-body` | 13 / 20 | 400, 600 | Everything else, buttons, fields |
| `text-section` | 15 / 20 | 600 | Section and card group headings |
| `text-lead` | 15 / 24 | 400 | The line under a page title |
| `text-heading` | 18 / 24 | 600 | Panel and dialog headings |
| `text-title` | 24 / 32 | 600 | Settings pages, larger dialogs |
| `text-headline`, `text-stat` | 32 / 40 | 600 | Page title; one big number |
| `text-display` | 40 / 48 | 600 | Not used on a page now; the Home question is `text-title` so the page stays compact |

- No half pixels and no hand-typed sizes (`text-[..px]`).
- Three weights: 400, 500, 600. No thin weights.
- Sentence case. Left aligned. Numbers that change or stack use tabular figures.
- Long text stops at about 70 characters a line and may use `leading-relaxed`.
- Text drawn on a user's video, lyric, thumbnail or a copy of YouTube is content, not interface, and is exempt.

From: Apple macOS text styles; the 12 px reading floor from Fluent, Carbon and Material.

## 3. Grid and window sizes

- Shell: a fixed left rail, then the page. Window margin 24 at every width (16 under 640). Everything in the page starts on the same left edge.
- Page width: 1280 for normal pages, 1440 for picture-heavy ones, 960 for reading and forms, full width for work areas (Studio, Editor).
- Cards sit on a 12 column idea: 1, 2, 3 or 4 across, 16 px gutters. Columns flex, gutters do not.
- Breakpoints, and only these: `sm` 640, `md` 768, `lg` 1024, `xl` 1280, `2xl` 1536. A part that lives beside a panel measures its own width with a container query instead.
- When it gets narrow: stack side by side parts, drop a column, then hide extra details. Never hide an action or need sideways scrolling.

## 4. Controls

| Size | Height | Use |
|---|---|---|
| Small | 28 | Rows, toolbars, inside cards (macOS default control) |
| Normal | 32 | Buttons, fields, selects, tabs. A field and the button beside it match |
| Large | 40 | Rail items, top bar, the one main action of a work page |

- Nothing you click is under 24 by 24 px, hit area included. Icon buttons have a name and a tip.
- One filled lime button per area. Buttons side by side share a size.
- Icons: 12 with micro, 14 with caption and body, 16 in icon buttons, 20 and 24 for empty states and big tiles.

## 5. Corners

`4` tags and small marks, `8` controls, menu rows and pictures, `12` menus and boxes inside a card, `16` cards and windows, full round for buttons and pills.

## 6. Reading and access

- Text reaches 4.5:1 in both themes (checked by a test), 7:1 for main text. Control edges and focus reach 3:1.
- Keyboard focus is a 2 px ring, 2 px out, on everything that can be clicked.
- Color never speaks alone: a word or a shape says it too.
- Text size: Settings, Look makes the whole app 100 to 150%. Ctrl and plus goes further.
- Less motion (Windows or Settings) stops every animation. Otherwise 150 to 250 ms.
- Loading, empty and failed states say what is happening and what to do next.

## 7. Look

Kept from LimeSauce: near-black or warm paper ground, one lime accent, solid cards with a hairline, glass only on the
rail and menus, Space Grotesk for titles and Geist for everything else.

## Sources

- Apple: developer.apple.com/design/human-interface-guidelines (typography, accessibility, layout, buttons, color, dark-mode, motion)
- Fluent 2: fluent2.microsoft.design and Microsoft's Windows app guidance (4 px rule, type ramp, focus)
- Carbon: carbondesignsystem.com (spacing scale, control heights, 2x grid)
- Material 3: m3.material.io (24 px window margin, target spacing, text enlargement)
- Ant Design: ant.design (24 columns with fixed gutters, one height per control tier)
- Atlassian: atlassian.design (8 px base, spacing by relationship)
