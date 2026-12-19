# Contributing

Welcome. Code, testing, bug reports and questions are all useful here. One thing is shared by all of it: old hardware comes first. A change that stops a 4th-gen iPod touch or an old Android phone from playing doesn't go in, however nice it is on a new one.

## If you write code

1. Set up with [4 · Run it yourself](docs/04-setup.md).
2. Before a pull request, run:
   ```bash
   npm test                      # everything twice: as usual, and with the big-endian code forced on
   node scripts/smoke.js node server.js   # the server starts and serves its pages (port 6199)
   ```
3. Keep everything in `public/` ES5: no `let`, `const`, arrow functions, template strings, `fetch` or promises, so old browsers still load the pages.
4. Keep the server free of compiled modules, so it still runs on every CPU in [5 · Platforms and CPUs](docs/05-platforms.md).
5. In the pull request, say what you changed and what you tried it on, real devices especially.

Tests, builds and the code layout are in [7 · Development](docs/07-development.md).

## If you test on real hardware

This is the most useful help right now. Much of it has only run in tests or on one setup: a real iPod touch, Windows, a Mac or another iPhone as the AirPlay sender, a single Google speaker, a Raspberry Pi or other ARM board. [6 · Known issues](docs/06-known-issues.md) lists what's untested.

When you report what you found, open an issue with:

- the devices: model, system version and browser
- the server's system and CPU, and how you run it (from source or an executable)
- what you did, and what you heard or saw
- the server's log, from its console or the **Debug Logs** box on the player page

What worked is worth reporting too: it's how the untested list gets shorter.

## How we work together

Be kind, be specific, and assume good intent. Say what you tried and what happened; a log or a short recording beats a long description.
