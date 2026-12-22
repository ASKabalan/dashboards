# Theme tokens

The hub app defines these CSS custom properties in every page, for its light and dark themes. Use them with a fallback, so that the page also reads well outside the app: `background: var(--hub-surface, #ffffff)`.

| token | use | light | dark |
|---|---|---|---|
| `--hub-bg` | page background | `#faf9f6` | `#1a1917` |
| `--hub-surface` | cards, panels | `#ffffff` | `#242320` |
| `--hub-surface-2` | raised areas, table headers, code | `#f2f0ea` | `#2e2c28` |
| `--hub-fg` | text | `#1f1e1b` | `#ecebe6` |
| `--hub-muted` | secondary text | `#6b675f` | `#a19d93` |
| `--hub-border` | lines | `#e3dfd5` | `#3a3833` |
| `--hub-accent` | links, main buttons | `#2c5d8f` | `#7fb0e0` |
| `--hub-accent-fg` | text on the accent | `#ffffff` | `#10161c` |
| `--hub-ok` | success | `#2e7d4f` | `#6cc28f` |
| `--hub-warn` | warning | `#a86a00` | `#e0a84a` |
| `--hub-danger` | failure | `#b3261e` | `#f08a80` |
| `--hub-chart-1` … `--hub-chart-8` | data series, in order | see below | see below |
| `--hub-font-sans` | interface text | system sans | |
| `--hub-font-serif` | long reading text | system serif | |
| `--hub-font-mono` | code | system monospace | |
| `--hub-radius` | corners of cards | `10px` | |

The first seven light chart colours are seven of Okabe and Ito's eight colours for colour-blind readers, in this order: blue `#0072b2`, orange `#e69f00`, green `#009e73`, pink `#cc79a7`, sky `#56b4e9`, vermilion `#d55e00` and yellow `#f0e442`. The eighth is the muted grey `#6b675f`, in place of their black. The dark ones are the same hues, lightened for a dark background: `#4ea3e0`, `#f0b03a`, `#2fc49a`, `#e08fc0`, `#8fd0f5`, `#f07a3a`, `#f5ea70` and `#a19d93`.

In the app, `<html data-theme="light">` or `"dark"` follows the user's setting. A page that draws on a canvas reads the colours with `getComputedStyle(document.documentElement).getPropertyValue("--hub-fg")` and redraws in `hub.onTheme`.
