# NL charging map

A map of the public charging points in the Netherlands that shows which ones are free right now, and tells you when a full one near you frees up.

**Open it: https://buracc.github.io/nl-charging-map/**

![The map around Utrecht, with free chargers in green](docs/screenshot.jpg)

- Search for an address or use your location to see what is free nearby, nearest first.
- Filter on plug, power and distance.
- Open a place to see each charger: free, in use or out of order, its plugs and power, and the opening hours.
- Get an alert when a full location nearby, or one you chose, has a free charger again. Keep the page open for this.

The data is [NDW open data](https://opendata.ndw.nu/). NDW publishes a new file every minute.

## Run it yourself

You need [Node.js](https://nodejs.org/) 20 or newer (tested with 24). There is nothing to install.

```bash
node server.mjs
```

Then open http://localhost:4780.

It shows the same as the public site, but gets the data from NDW itself. That is a download of about 16 MB per update, and only happens while the page is open.

| Environment variable | Default | Meaning |
|---|---|---|
| `POLL_MINUTES` | `1` | Minutes between updates, a whole number |
| `PORT` | `4780` | Port of the local server |
| `HOST` | `127.0.0.1` | Address to listen on. `0.0.0.0` lets other devices on your network open the map, but browsers then block location and notifications |

## How the public site works

```
NDW open data  ->  Cloudflare Worker  ->  page on GitHub Pages
```

Browsers may not read opendata.ndw.nu directly, because it sends no CORS headers. NDW's file is also large: about 16 MB, or 190 MB unpacked. The Worker in [`worker/`](worker/) reads it and makes small files for the page:

| File | Size | When the page gets it |
|---|---|---|
| Status of every charger | about 40 kB | every update |
| Addresses, coordinates and plugs | about 3.3 MB | on the first visit, and again about once a day |
| Details of the place you open | about 20 kB | when you open it |

This happens in one place (a Durable Object), so NDW gets at most one request every `POLL_MINUTES` (2 minutes on the public site), however many people have the page open or reload it. When nobody has it open, NDW gets none. The local version uses the same code, in [`shared/`](shared/).

The Worker only answers the website in `ALLOWED_ORIGIN`. Its address is not in the source code, and the local version does not use it. If you fork this project, please use your own Worker:

1. In `worker/wrangler.toml`, set `ALLOWED_ORIGIN` to `https://<your GitHub name>.github.io`. In `shared/feed.mjs`, set `PROJECT` to the address of your repository, so NDW can see who is asking.
   `POLL_MINUTES` in `worker/wrangler.toml` is the number of minutes between requests to NDW.
2. Put the Worker online. The free Cloudflare plan is enough. The last command prints its address.

   ```bash
   npx wrangler login
   npx wrangler deploy --config worker/wrangler.toml
   ```

3. In your repository, under **Settings > Secrets and variables > Actions > Variables**, add:
   - `DATA_URL`: the address of your Worker
   - `POLL_MINUTES`: minutes between updates of the page (1 if you leave it out). Use the same number as in `worker/wrangler.toml`
4. Under **Settings > Pages**, choose **GitHub Actions** as the source, then run the **Publish to GitHub Pages** workflow. Run it again after changing a variable.

## Good to know

- Statuses come from the charging companies. NDW does not guarantee that they are complete or correct, and neither does this project.
- Addresses you search for go to [PDOK](https://www.pdok.nl/), the Dutch government's address service. Your location stays in your browser, but the map tiles you load show [OpenFreeMap](https://openfreemap.org/) roughly where you are looking.

## Credits

Charging data: [NDW](https://www.ndw.nu/) (CC0). Map: [MapLibre](https://maplibre.org/), [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/) and [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Address search: PDOK.

This is a personal project and is not affiliated with NDW. The code is available under the [MIT license](LICENSE).
