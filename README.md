# NL charging map

A map of the public charging points in the Netherlands that shows which ones are free right now, and tells you when a full one near you frees up.

**Open it: https://buracc.github.io/nl-charging-map/**

![The map around Utrecht, with free chargers in green](docs/screenshot.jpg)

- Search for an address or use your location to see what is free nearby, nearest first.
- Filter on plug, power and distance.
- Get an alert when a full location nearby, or one you chose, has a free charger again. Keep the page open for this.

The data is [NDW open data](https://opendata.ndw.nu/). NDW publishes a new file every minute.

## Run it yourself

You need [Node.js](https://nodejs.org/) 20 or newer (tested with 24). There is nothing to install.

```bash
node server.mjs
```

Then open http://localhost:4780.

Your own copy shows more than the public site, because it reads NDW's detailed file: the status of each charger (in use, out of order, not known), town names, opening hours and parking information. That file is about 16 MB per update, and is only downloaded while the page is open.

| Environment variable | Default | Meaning |
|---|---|---|
| `POLL_MINUTES` | `1` | Minutes between updates, a whole number |
| `PORT` | `4780` | Port of the local server |
| `HOST` | `127.0.0.1` | Address to listen on. `0.0.0.0` lets other devices on your network open the map, but browsers then block location and notifications |

## How the public site works

```
NDW open data  ->  Cloudflare Worker  ->  page on GitHub Pages
```

Browsers may not read opendata.ndw.nu directly, because it sends no CORS headers. The Worker in [`worker/`](worker/) passes on NDW's summary file (about 4.5 MB). It keeps its own copy, so NDW gets about one request a minute per Cloudflare location, however many people have the page open.

The Worker only answers the website in `ALLOWED_ORIGIN`. Its address is not in the source code, and the local version does not use it. If you fork this project, please use your own Worker:

1. In `worker/wrangler.toml`, set `ALLOWED_ORIGIN` to `https://<your GitHub name>.github.io`.
2. Put the Worker online. The free Cloudflare plan is enough. The last command prints its address.

   ```bash
   npx wrangler login
   npx wrangler deploy --config worker/wrangler.toml
   ```

3. In your repository, under **Settings > Secrets and variables > Actions > Variables**, add:
   - `DATA_URL`: the address of your Worker
   - `POLL_MINUTES`: minutes between updates (optional, 1 if you leave it out)
4. Under **Settings > Pages**, choose **GitHub Actions** as the source, then run the **Publish to GitHub Pages** workflow. Run it again after changing a variable.

## Good to know

- Statuses come from the charging companies. NDW does not guarantee that they are complete or correct, and neither does this project.
- The public site cannot tell "in use" from "out of order": it only knows how many chargers are free.
- Addresses you search for go to [PDOK](https://www.pdok.nl/), the Dutch government's address service. Your location stays in your browser, but the map tiles you load show [OpenFreeMap](https://openfreemap.org/) roughly where you are looking.

## Credits

Charging data: [NDW](https://www.ndw.nu/) (CC0). Map: [MapLibre](https://maplibre.org/), [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/) and [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Address search: PDOK.

This is a personal project and is not affiliated with NDW. The code is available under the [MIT license](LICENSE).
