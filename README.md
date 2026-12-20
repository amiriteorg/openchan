<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/mark-dark.svg">
    <img src="assets/mark-light.svg" width="72" height="72" alt="openchan">
  </picture>
</p>

<h1 align="center">openchan</h1>

<p align="center">
  Images from everywhere, and anonymous boards to talk about them.<br>
  <a href="https://openchan.app">openchan.app</a>
</p>

<br>

openchan puts two things side by side. One is a feed that gathers images from open archives, museums, design collections and the fediverse. The other is an imageboard where anyone can start a thread without an account. You find something, keep it, sort it into a collection, and bring it to a board when you want to talk about it.

It is built to stay out of the way: one search box, three tabs, nothing to sign up for.

## What it does

**Feed.** One search across 26 sources: museums and archives, Are.na channels, Bluesky, Mastodon, Pixelfed, Lemmy, Misskey, stock and media libraries, and the boards themselves. Results are merged and de-duplicated: the same picture, the same post, a post shared to several platforms, or a numbered series all show once. They are filterable by resolution and shape, and ranked by how clearly they match and how good they measurably are.

**AI images, your call.** Images with evidence of AI generation are hidden by default and shown with a badge when you turn them on. The evidence comes from the file itself (C2PA and IPTC markers, generator names, Stable Diffusion prompt data), from what the poster or source says (#aiart, #midjourney, Danbooru's ai-generated tag), and, as a weak hint only, from typical generator image sizes. Camera metadata counts against.

**Boards.** Anonymous threads with images, powered by [jschan](https://gitgud.io/fatchan/jschan). Signed-in users can open new boards. Moderation happens in the open: removals are logged publicly.

**Library.** Saved images and named collections. A collection shows its colour palette, exports as a single moodboard image, and can be posted to a board as a thread.

**On a phone.** Everything you reach for sits at the bottom of the screen. A left / neutral / right setting moves posting, search and the image actions under your thumb.

**Accounts are optional.** A username and a passkey, or a password, and nothing else. An account only syncs your saved images and collections. It is never attached to what you post.

## What it shows

openchan doesn't tidy the world up. Its sources are raw: protest photos, war archives, propaganda posters, anatomy plates, explicit art, posts many people will find ugly or wrong. They stay. Nothing is removed for being political, unpleasant or unpopular, and no source is ranked down for what it says.

What the feed does leave out is noise: spam and ads, screenshots of text, broken or tiny files, the same picture twice. Sexual material sits behind the 18+ switch in the menu rather than being deleted. Anything else someone put a warning on, violence, death, war, politics, shows to everyone blurred with that warning: one tap and you see it. Pictures whose own words describe death, injury, violence, disease, self-harm or animal death get such a label too, even when nobody warned. One set of rules (`src/lib/contentTags.ts`) judges every picture wherever it comes in, and stored pictures are judged again when the rules change; each rule can be seen and adjusted in Admin → Rules. The design categories hold pictures to their topic more strictly; that is about relevance, not taste. Every upload is checked against a hash blocklist before it reaches a board; filling that list with known illegal material is the operator's job.

## How it is put together

```
browser
  └─ Cloudflare Worker        TLS, edge cache, reduces the client IP to keyed hashes
      └─ Cloudflare Tunnel    no open ports on the server
          └─ Anubis           proof-of-work check, only in front of sign-up and sign-in
              └─ openchan-gate (Rust)
                   ├─ /          the web app            web/
                   ├─ /api/      search and image proxy  server/
                   ├─ /auth/     accounts                gate/src/auth.rs
                   └─ everything else → jschan, with MongoDB and Redis
```

The gate is a small Rust service that sits where nginx would. It serves the app and jschan's pre-rendered pages from disk. Every upload is checked against a hash blocklist before jschan sees it. It also hands jschan a pseudonym instead of an address, and it keeps no access log.

## Privacy

- A visitor's IP address goes no further than the edge. Everything behind it sees a keyed hash.
- No email, no phone number, no analytics, no third-party requests from the app.
- Posts store only a hash of that pseudonym, and accounts store only a username, a password hash (Argon2id) or passkey, and your saved lists.
- Server-side fetches of outside images refuse private and internal addresses.

## Running it

You need Node 22, and Rust if you want the gate.

```sh
npm install
npm run dev:web        # the app on :5174, using openchan.app as its backend
```

To point the app at your own gate, set `OPENCHAN_ORIGIN=http://localhost:4173`.

The full stack — jschan, MongoDB, Redis, Anubis and the gate — installs without root on a Debian machine with the scripts in [`deploy/jschan`](deploy/jschan). [`deploy/README.md`](deploy/README.md) walks through it, and [`deploy/netcup.md`](deploy/netcup.md) covers a systemd host.

```sh
npm test                       # unit: image identity, topic classifier, relevance gate
npm run test:live              # live: every topic against a running server (OPENCHAN_URL)
(cd gate && cargo test)        # gate: accounts, scanning, routing
```

The live suite asks each topic for results and checks what a person would notice: enough images from several sources, no duplicates, no music or book catalogues in design feeds, no ads or screenshots of text, nothing tiny, and results that are actually about the topic.

## Layout

| Path | What lives there |
|---|---|
| `web/` | the app: feed, boards, library, accounts |
| `gate/` | the Rust front door |
| `server/` | search across sources, image proxy, quality checks, index |
| `deploy/` | install and start scripts, jschan theme, edge worker, Anubis policy |
| `src/` | shared code, plus the original [studio](docs/studio.md) still served at `/feed/` |

## License

[AGPL-3.0](LICENSE). jschan is AGPL as well. If you run a modified openchan for others, share your changes.
