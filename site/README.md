# Website

Static pages for Dermes: an English homepage with Simplified Chinese and Japanese versions of their own. There is no build step, no script, no web font and no request to any other site, so the pages work from a local folder as well as from a static host.

| Path | Contents |
| --- | --- |
| `index.html` | English homepage |
| `zh-CN/index.html` | Simplified Chinese version |
| `ja/index.html` | Japanese version |
| `assets/css/site.css` | The only stylesheet. Colors follow the system appearance, and the wallpaper behind the window is the one the README screenshots use. |
| `assets/img/` | Screenshots resized to 1600 px, the app icon and the social cover |

## Preview locally

From the repository root:

```sh
python3 -m http.server 8000 --directory site
```

Then open <http://localhost:8000/>. Opening `index.html` from the Finder works too, because every link and image path is relative.

## Pages

Each page has the same sections in the same order: the window and the main links, what the app does, how it works, what to know before installing, three steps to get started, where to contribute, and a few questions. The English page carries the full text. The Chinese and Japanese pages are shorter and send readers to their own README for details:

- `README.md`
- `README.zh-CN.md`
- `README.ja.md`

When a section changes on one page, change it on the other two.

## Links

- Documentation lives on GitHub. Link to it as `https://github.com/Arismemo/Dermes/blob/main/<file>` and add the language folder to the README name where one exists.
- The download links point to <https://github.com/Arismemo/Dermes/releases/latest>, so they keep working after a new release.
- `ROADMAP.md` and `CODE_OF_CONDUCT.md` are linked from the Contribute section. They are maintained with the other project documents in the repository root.
- Keep the three statements that the project is independent and unofficial: under the window, in the list before installing, and in the footer.

## Images and screenshots

The screenshots are resized copies of the files in `assets/screenshots/`. They show the English interface with sample data from a fictional app, rendered from `dist/` with simulated IPC, so no personal data is in them. To refresh them, replace the files in `assets/img/` with new 1600 px JPEGs of the same names and update the `width` and `height` attributes of the matching `<img>` elements. The two workspace images are cropped to the window itself, because the page draws the wallpaper and rounds the corners. The window is linked twice, once for each appearance, because a link cannot choose its target by appearance. The stylesheet shows the link that matches and does not render the other, so only one is ever visible or reachable with the keyboard.

## Accessibility and narrow screens

- Each page sets `lang`, starts with one `h1`, uses landmarks for the header, navigation, main content and footer, and has a skip link.
- Text and background colors in `site.css` keep a contrast of at least 4.5:1 in light and dark appearance.
- All motion is limited to a hover transition on the buttons, and it is switched off under `prefers-reduced-motion`.
- The layout changes at three widths. From 1200 px down, the header has no download button, because the top of the page has one. Below 900 px, lists of three become one column and the navigation moves to a row of its own, which wraps onto a second line where the five links do not fit, so none of them is hidden or made smaller. Below 760 px, the cards become one column and the header stops sticking to the top of the screen.

## Before publishing

The site has no public address yet, so the pages carry no canonical URL. The `og:image` and `twitter:*` tags use relative paths, which social platforms ignore. When the site is deployed, put the absolute address of the deployed site into those tags and add the canonical link.
