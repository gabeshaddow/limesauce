# design/ui: LimeSauce primitives

Radix behavior (keyboard, focus trap, dismiss, ARIA) styled with `design/tokens.css`.
Patterns follow shadcn/ui (MIT), rewritten against our tokens and the `.btn` system in `index.css`.

- Import from the file, e.g. `import { Switch } from '../design/ui/switch'`. There is no barrel on purpose: a barrel made Rollup keep Dialog and Menu in the first-load chunk.
- Never import `radix-ui` outside this folder (tests/ui-primitives.test.ts enforces it).
- No `X.displayName = ...` lines: they are module side effects and defeat tree-shaking.
- No raw hex colors here; read tokens.

| File | Gives you |
|---|---|
| cn.ts | `cn()` = clsx + tailwind-merge that knows our text-* size tokens |
| button.tsx | `Button` with `variant` primary/secondary/ghost and `size` md/sm/icon, `busy`, `asChild` |
| dialog.tsx | Modal dialog with overlay, glass panel, labeled close button |
| popover.tsx | Non-modal glass panel anchored to a trigger |
| dropdown-menu.tsx | Menus with radio items and caps labels |
| tooltip.tsx | One-line hint for icon-only controls (wrap app in `TooltipProvider`) |
| tabs.tsx | Pill segmented sub-nav (the one allowed level under a rail tab) |
| switch.tsx | On/off switch, lime when on |
| toggle-group.tsx | `Segmented` single choice (grid/list, Dark/Light, period) |
