<div align="center">

<img src="public/icon.svg" width="96" alt="">

# Lattitude

**A friendly latency monitor for your connection.**

A speed test tells you how things are right now. Lattitude keeps watching, so you can see<br>
when your connection slowed down, how often that happens and which side of your router to blame.

[![Tests](https://github.com/Troglobitten/lattitude/actions/workflows/tests.yml/badge.svg)](https://github.com/Troglobitten/lattitude/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-0f766c)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img src="docs/images/overview-light.png" alt="The overview: a smiling globe that says 'Smooth sailing', a graph with the latency of four targets over seven days, and a table with their numbers." width="900">
</picture>

</div>

## What you get

- **An answer in one sentence.** Fine, choppy or out, and whether the trouble is in your home network or past your router.
- **Graphs from 15 minutes to a year.** Drag over a graph to zoom in. Lost replies are shown below it.
- **The slow hours of your week**, so "it's always bad in the evening" becomes something you can show your provider.
- **Outages** with their start and length.
- **Good enough for what?** A simple grade for gaming, video calls and browsing.
- **Four kinds of checks:** ping, web page, port and DNS server.
- Light and dark, phone and desktop, CSV download. Nothing is loaded from other companies.

<details>
<summary>One target up close</summary>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/target-dark.png">
  <img src="docs/images/target-light.png" alt="One target: typical latency, slowest 5%, jitter and loss, a graph with its normal spread, a histogram, outages, and a grid of the week by hour." width="900">
</picture>
</details>

## Start it with Docker

Save [compose.yaml](compose.yaml) in an empty folder and run this in it:

```sh
docker compose up -d
```

Or without Compose:

```sh
docker run -d --name lattitude --restart unless-stopped -p 4528:4528 -v lattitude-data:/data ghcr.io/troglobitten/lattitude:latest
```

Open `http://<address of your server>:4528`. It starts by pinging Cloudflare, Google and Quad9 every 5 seconds.

**Then add your router.** With something at home to compare with, Lattitude can tell a Wi-Fi problem from a provider problem.

The image works on normal PCs and on 64-bit ARM boards such as a Raspberry Pi.

## Settings

Targets are managed on the page itself. These go in `compose.yaml`:

| Variable | Default | Meaning |
|---|---|---|
| `PUID`, `PGID` | `1000` | The user and group that Lattitude runs as and that own the data |
| `LATTITUDE_PASSWORD` | none | Ask for this password. Any user name works |
| `LATTITUDE_RETENTION_DAYS` | `365` | Days of history to keep |
| `PORT` | `4528` | Port inside the container |

There is no password by default, and anyone who can open the page can also add targets. Keep it on your own network, or set a password and put it behind an HTTPS proxy.

## Good to know

**Where you run it matters.** Lattitude measures from the machine it runs on. A wired server shows your line. A laptop on Wi-Fi shows your Wi-Fi as well. Docker Desktop on Windows or Mac runs containers in a virtual machine, which can affect the numbers.

**What the numbers mean.** *Typical* is the median: half of the replies were faster. *Slowest 5%* is the 95th percentile. *Jitter* is the average difference between one reply and the next. An *outage* is three or more lost checks in a row.

**How history is kept.** Every reply for two days, summaries per minute for a month, and summaries per hour after that. The summaries keep the spread of the replies, so percentiles stay within about 1%.

**Ping is not permitted?** Docker normally allows it. If your setup does not, add this to the service:

```yaml
    sysctls:
      net.ipv4.ping_group_range: "0 2147483647"
```

**Your own folder for the data?** Replace `lattitude-data:/data` with `/your/folder:/data` and set `PUID` and `PGID` to your own user and group. `id <your user name>` shows them. Lattitude takes ownership of that folder itself, so give it one of its own.

## Start it without Docker

You need [Node 24](https://nodejs.org) or newer. There is nothing to install or build.

```sh
git clone https://github.com/Troglobitten/lattitude.git
cd lattitude
npm start
```

Only want to look around? `npm run demo` shows a month of made-up history on port 4529.

`npm test` runs the tests.

## License

[MIT](LICENSE)
