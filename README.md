# NetShell RGSX

Reads a catalogue of platforms and games, and puts the files you pick into the platform folders that
the library already scans.

The catalogue is not built in. You choose it in the settings row at the top of the window: a folder
on this PC, or an `http(s)` address to a copy of that folder (a raw GitHub folder, an archive.org
item folder, any web server).

## The folder

One JSON file per platform, named after the platform folder:

```
catalogue/
  snes.json           the games of the snes folder
  megadrive.json      the games of the megadrive folder
  3do.json            ...
```

Each file is an array of rows. A row is a short list of `name, url, size`, or an object with named
fields; both work in the same file:

```json
[
  ["Example Game (USA).zip", "https://archive.org/download/…/Example%20Game%20(USA).zip", "3.2 MB"],
  { "name": "Another Game", "url": "https://…", "size": "467.4M" }
]
```

`url` can be a plain `http(s)` file, a torrent or magnet link, or a hoster page. `file` (objects
only) sets the saved file name; without it the row name is used.

## platforms.json (optional in a folder)

Without it, the file name is the platform: `snes.json` shows as "snes". Add a `platforms.json` when
you want real names or a set order:

```json
[
  { "id": 1, "name": "Super Nintendo", "folder": "snes" },
  { "id": 2, "name": "Mega Drive", "folder": "megadrive" }
]
```

`folder` picks the file to read (`snes.json`), and it is the folder a download lands in. An
`artwork/1.png` beside the files is used as that platform's picture.

An `http(s)` address needs a `platforms.json`, because a web address cannot list its own files.

`example-catalogue/` has a small copy of this shape.

## What it does not carry

No catalogue address, no game links and no BIOS files live in this repository. The address and the
files come from whoever sets it up.

## Tests

The app has no test command. Run it with `npm start`.
