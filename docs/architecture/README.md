# Architecture diagram

The diagram in the main `README.md` shows the whole home lab: the AWS resources of the two CDK stacks, the Pangolin VPS, HomeNAS, the repos on Gitea and GitHub, and the image registry. It is not limited to the contents of this repo.

| File | What it is |
| --- | --- |
| `architecture.svg` | The source. Edit only this file. |
| `build.py` | Writes the two theme files from the source. |
| `requirements.txt` | The Python packages that `build.py` uses. |
| `architecture-light.svg`, `architecture-dark.svg` | Generated files. The main `README.md` shows the one that matches the GitHub theme of the reader. Do not edit them. |

## Update the diagram

1. Edit `architecture.svg` in a text editor. The next section describes how the file is built.
2. Write the theme files. Run these commands in the repo root. You need the first two commands only once. They install the Python packages:

   ```zsh
   python3 -m venv .venv
   .venv/bin/pip install -r docs/architecture/requirements.txt
   .venv/bin/python docs/architecture/build.py
   ```

3. Check the result. Open `architecture-light.svg` and `architecture-dark.svg` in a browser. Make sure that no text goes outside its box and that no label touches an arrow.
4. Commit the three SVG files together.
5. In the pull request, open the rendered `README.md` and look at the diagram in the light and the dark GitHub theme.

### Text and font

The diagram uses Libre Franklin, the same font as the web page of the diagram. GitHub shows an SVG as an image and does not let it load fonts. So `build.py` draws each `<text>` element of the source as outlines of the Libre Franklin letters. It downloads the font from the Fontsource files on the jsDelivr CDN, pinned to version 5.3.1. It checks the file against `FONT_SHA256` and keeps it in `~/.cache/home-lab`, so only the first build downloads it. To use a newer version of the font, change `FONT_URL` and `FONT_SHA256` in `build.py` and build the theme files again. The theme files have no `<text>` elements, and they look the same on all systems.

- In the source, write text as usual, in `<text>` elements with one line each. The browser shows the source with Libre Franklin only if it is installed, so check the result in the theme files.
- `build.py` gets the size and the weight of each text from its class. The values are in `TEXT_CLASSES` in `build.py`. If you change a text rule in the `<style>` of the source, change `TEXT_CLASSES` too.
- Libre Franklin has no `→`. `build.py` draws it. If `build.py` stops with "Libre Franklin has no …", add the character to `DRAWN` in `build.py`, or use other text.

## How `architecture.svg` is built

The file is plain SVG. Positions are in px, in a 1280 × 1208 area (`viewBox="-20 -20 1280 1208"`). The parts follow each other in the file, and each part starts with a comment:

| Comment | Part |
| --- | --- |
| `Your phones` | The two phones at the top, with the Pangolin and WireGuard addresses |
| `VPS` | The RackNerd VPS: Traefik, addy.io, Pangolin, and Gerbil. Also the envelope for the email that addy.io receives |
| `AWS Cloud`, `Region`, `PangolinVpsStack`, `NasDnsStack` | The AWS part |
| `Tunnel`, `Home arrows to AWS` | Labels of the arrows between the sections |
| `HomeNAS` | The services on the NAS |
| `Gitea` | The `home-lab-stacks` repo |
| `GitHub` | The `home-lab` repo, GitHub Actions, and GHCR |
| `Legend` | The key under the diagram |
| `Arrows, drawn last so they sit on top` | All arrows |

The `<style>` element at the top sets the colours. Each colour has a light and a dark value, for example `--teal:light-dark(#0d7680,#4fb8c0)`. `build.py` keeps one value for each theme.

Use these classes:

| Class | Use |
| --- | --- |
| `zone` | Border of a section (RackNerd VPS, HomeNAS, Gitea, GitHub) |
| `box` | A card in a section |
| `ext` | Dashed border: something outside the home lab, for example the shared `raaedkabir.com` zone |
| `awc`, `awr`, `aws` | AWS Cloud, Region, and stack borders, in the colour of their icons |
| `h`, `s`, `z` | Card title, line under a card title, and section title |
| `ar t`, `ar a`, `ar g` | Arrows: requests to services (teal), calls to AWS (claret), build and deploy (grey) |
| `lt`, `la`, `lg` | Arrow labels in the same three colours |

### Rules

- Show the whole home lab, not only what this repo deploys. Do not add notes such as "not in this repo".
- Give each arrow class `ar` and one colour class. All arrows have the same width. Only the colour and the arrowheads change.
- Draw each arrow only straight across or straight up and down. If an arrow turns, make every turn a right angle. Use `<line>` for a straight arrow and `<polyline>` for one that turns.
- Put new arrows in the last block of the file, so that they are on top of everything else. Use the markers `#mt`, `#ma`, and `#mg` for teal, claret, and grey arrowheads.
- Start the text in a card at the top of the card. Make all cards in a row the same height.
- Make cards that are stacked in one column the same width, as in the RackNerd VPS section.
- Draw the AWS part in the style of the AWS architecture diagrams. Use the official icons, all at 32 × 32 px. Put the AWS Cloud, Region, and stack icons in the top-left corner of their border.
- Leave 12 px on every side of each stack border: below the Region icon, beside and above the Region border, and between the two stacks.
- Put the Gitea and GitHub logos to the left of their section titles. Make both logos 20 px tall, with their tops and bottoms aligned.
- Keep arrows clear of the section titles.

### Icons

The icons are `<symbol>` elements in `<defs>`. Show one with `<use href="#ID" x="…" y="…" width="32" height="32"/>`.

| ID | Icon |
| --- | --- |
| `i-aws` | AWS Cloud group |
| `i-flag` | Region group |
| `i-cfn` | AWS CloudFormation |
| `i-r53` | Amazon Route 53 |
| `i-ses` | Amazon Simple Email Service |
| `i-user` | AWS Identity and Access Management |
| `i-phone` | Mobile client resource |
| `i-gitea` | Gitea logo |
| `i-github` | GitHub mark |

The Gitea logo is `assets/logo.svg` from the [Gitea repo](https://github.com/go-gitea/gitea). The GitHub mark is `mark-github-24.svg` from [Primer Octicons](https://github.com/primer/octicons). The `viewBox` of each is cut to the edges of the logo, so that `height="20"` makes the logo itself 20 px tall.

The other icons are from the [AWS Architecture Icons](https://aws.amazon.com/architecture/icons/). To add an AWS icon:

1. Download the icon package from that page. Use the 64 px SVG of a service, the 32 px SVG of a group, or the 48 px SVG of a resource.
2. Copy the `<path>` elements of the icon into a new `<symbol>` with the same `viewBox` as the icon file.
3. If the icon has a `<linearGradient>`, copy it into the symbol too, and give it an ID that no other element has. Two gradients with the same ID show the wrong colours.
