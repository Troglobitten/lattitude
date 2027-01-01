# Changes

## 0.1.1

- Choose the user and group with `PUID` and `PGID`. Lattitude takes ownership of its data folder itself, so your own folder works without `chown`
- Coming from 0.1.0? Use the new `compose.yaml`: it has extra `cap_add` lines

## 0.1.0

The first version.

- Measures latency by ping, web page, port or DNS server
- Says in one sentence whether the connection is fine and, if not, on which side of the router the trouble is
- Graphs from 15 minutes to a year, with lost replies, outages, spread and the slow hours of the week
- Runs as a small Docker container on PCs and 64-bit ARM boards
