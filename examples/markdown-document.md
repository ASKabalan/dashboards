# A document in the hub

`dashboard publish markdown-document.md` turns this file into a page: headings, tables, code with highlighting and mathematics. The page follows the app's light and dark themes, and works offline.

## Mathematics

Inline mathematics goes between single dollars, like $ax^2 + bx + c = 0$. A displayed equation goes between double dollars:

$$
x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
$$

## A table

| Source | Published as | Kind |
|---|---|---|
| a folder with `index.html` | the page itself | `page` |
| one `.md` file | this layout | `document` |
| one `.mp4`, `.png` or `.pdf` | a viewer page | `media` |

## Code

```python
import numpy as np

roots = np.roots([1.0, -3.0, 2.0])  # x^2 - 3x + 2 = 0
print(sorted(roots))                # [1.0, 2.0]
```

## Lists

- [x] Write the document.
- [ ] Publish it with `dashboard publish`.
