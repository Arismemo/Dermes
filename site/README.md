# Website

Static website for Dermes, published at <https://arismemo.github.io/Dermes/> with Simplified Chinese (`/Dermes/zh-CN/`) and Japanese (`/Dermes/ja/`) editions. It uses no build step, no external fonts, no third-party scripts and zero requests outside `/Dermes/`.

| Path | Contents |
| --- | --- |
| `index.html` | English homepage (`/Dermes/`) |
| `zh-CN/index.html` | Simplified Chinese homepage (`/Dermes/zh-CN/`) |
| `ja/index.html` | Japanese homepage (`/Dermes/ja/`) |
| `assets/css/site.css` | Shared stylesheet for light and dark appearances across desktop and mobile viewports |
| `assets/js/site.js` | Progressive enhancement for the interactive workbench, hero view switcher, appearance toggle, native `<dialog>` lightbox and on-demand video loader |
| `assets/img/` | Clean window screenshots, focused mobile/detail crops, app icons and the `1600×840` social cover |
| `assets/media/dermes-30s.mp4` | Optional 30-second product walkthrough (1.3 MB, loaded only when the visitor clicks play) |
| `.nojekyll` | Tells GitHub Pages to serve the tree verbatim without Jekyll processing |

## Preview under the `/Dermes/` subpath

To preview the site locally under the exact `/Dermes/` subpath used on GitHub Pages, create a temporary symlink or serve via a lightweight mount from the repository root:

```sh
python3 -c '
import http.server, os, pathlib, socketserver
site = pathlib.Path("site").resolve()
class H(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        p = path.split("?", 1)[0].split("#", 1)[0]
        if p == "/Dermes":
            p = "/Dermes/"
        if p.startswith("/Dermes/"):
            rel = p[len("/Dermes/"):]
            return str(site / rel)
        return str(site / "__not_found__")
with socketserver.TCPServer(("127.0.0.1", 8000), H) as httpd:
    print("Preview ready at http://127.0.0.1:8000/Dermes/")
    httpd.serve_forever()
'
```

Open <http://127.0.0.1:8000/Dermes/>, <http://127.0.0.1:8000/Dermes/zh-CN/> and <http://127.0.0.1:8000/Dermes/ja/>. Serving `site/` directly (`python3 -m http.server 8000 --directory site`) also works because internal assets and directory language links (`./`, `zh-CN/`, `ja/`, `../`) are relative.

## Metadata, links and progressive enhancement

- Each page carries its canonical URL, absolute `hreflang` alternates (`en`, `zh-CN`, `ja`, `x-default`) and absolute `og:url`, `og:image` and `twitter:image` tags under `https://arismemo.github.io/Dermes/`.
- Language switch links point to directory paths (`./`, `zh-CN/`, `ja/`, `../`) so the address bar never lands on `index.html`.
- Section anchors (`#features`, `#how-it-works`, `#walkthrough-video`, `#install`, `#install-details`, `#get-started`, `#contribute`, `#faq`) match across all three languages. Installation and SHA-256 verification steps live directly on the page at `#install-details` rather than pointing into a collapsed README `<details>` block.
- Every page states clearly that Dermes is an independent, unofficial client not affiliated with or endorsed by Nous Research (concisely under the hero action, in Before you install, and in the footer, avoiding repetitive disclaimer blocks).
- Without JavaScript, every section, download link, installation guide, FAQ item and full-size screenshot link remains readable and functional, and colors follow `prefers-color-scheme`.
