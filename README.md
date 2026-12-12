# NetShell RGSX

Reads a catalogue of platforms and games from a folder on this PC, and puts the files you pick into
the platform folders that the library already scans.

The catalogue is not built in, and nothing is looked up over the web. You choose a folder in the
settings row at the top of the window, and the JSON files in it are read from disk.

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

The `url` is where the game file comes from when you press Download. It can be a plain `http(s)`
file, a torrent or magnet link, or a hoster page. `file` (objects only) sets the saved file name;
without it the row name is used.

## platforms.json (optional)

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

`example-catalogue/` has a small copy of this shape. Copy it, put your platform files beside it, and
choose the folder in the app.

## What it does not carry

No catalogue, no game links and no BIOS files live in this repository. The folder comes from
whoever sets it up.

## Tests

The app has no test command. Run it with `npm start`.
