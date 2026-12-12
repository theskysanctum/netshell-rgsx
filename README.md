# NetShell RGSX

Reads a catalogue of platforms and games, and puts the files you pick into the platform folders that
the library already scans.

The catalogue is not built in. You choose it in the settings row at the top of the window: a folder
on this PC, or an `http(s)` address to a copy of that folder (a raw GitHub folder, an archive.org
item folder, any web server).

## The folder

```
catalogue/
  platforms.json      the platforms
  games/1.json        the games of platform 1, and games/2.json, games/3.json, ...
  artwork/1.png       optional picture for platform 1
```

`platforms.json` is an array, or `{ "platforms": [ ... ] }`:

```json
[{ "id": 1, "name": "Super Nintendo", "folder": "snes" }]
```

`games/<id>.json` is an array, or `{ "games": [ ... ] }`, and may also be named after the platform
folder (`games/snes.json`):

```json
[{ "name": "Example Game (USA)", "file": "Example Game (USA).zip", "url": "https://…", "size": "3.2 MB" }]
```

A game needs `name` and `url`. `file` is the name it is saved as, and `size` is only shown.
`url` can be a plain `http(s)` file, a torrent or magnet link, or a hoster page.

`example-catalogue/` in this folder is a small copy of the shape.

## What it does not carry

No catalogue address, no game links and no BIOS files live in this repository. The address and the
files come from whoever sets it up.

## Tests

The app has no test command. Run it with `npm start`.
