# ESP32 web flasher

**https://elwimen.github.io/esp-web-flasher/** — flash, back up and monitor ESP32-family boards from the browser (Web Serial: desktop Chrome, Edge or Opera). Nothing is uploaded anywhere.

- **Catalog** of ready images ([`firmware.json`](firmware.json)), filtered by the connected chip, or **your own `.bin`** at any offset.
- **Stub or ROM mode.** ROM mode (no flasher stub) is for boards where the stub fails, e.g. the CircuitMess Bit's USB-Serial/JTAG link.
- **MD5-verified writes**, **erase all** (stub), **backups** (stub fast read, or ROM `READ_FLASH_SLOW`), **serial monitor** that opens without resetting the board.
- **After flashing:** hard reset (RTS), **watchdog reset** (ESP32-S3; for boards where RTS resets land in download mode), or stay in the bootloader.

Built on a vendored [esptool-js](https://github.com/espressif/esptool-js) 0.7.1 (Apache-2.0, `esptool-js/LICENSE`) with fixes for ROM mode, found on real hardware:

| Problem in ROM mode | Symptom | Fix here |
|---|---|---|
| `FLASH_WRITE_SIZE` stays at the stub's 16 KB unless `runStub()` runs | `Failed to enter compressed flash mode failed with status 1,5` | use `chip.FLASH_WRITE_SIZE` (0x400) |
| `flashMd5sum` hex-encodes the ROM's 32 ASCII hex characters again | false "MD5 of file does not match" | decode and compare ourselves |
| no watchdog reset in esptool-js | board stays in download mode after RTS reset | write the RTC WDT registers like esptool.py |

## Add your project

The catalog is assembled automatically. [`tools/build_catalog.py`](tools/build_catalog.py) runs every hour (and on demand: Actions → *Update catalog* → Run workflow). It looks up every repository that

1. belongs to an owner listed in [`sources.json`](sources.json) and carries the GitHub topic **`esp-web-flasher`**, and
2. publishes **`flasher.json`** at the root of its GitHub Pages site, next to its images.

It validates the entries and commits `firmware.json` when something changed. A project whose manifest is temporarily unreachable keeps its previous entries.

`flasher.json` holds this project's entries:

```json
{
  "firmware": [
    {
      "id": "my-project",
      "name": "My project",
      "board": "Board name",
      "chip": "ESP32-S3",
      "description": "One line.",
      "project": "https://github.com/me/my-project",
      "parts": [{ "url": "https://me.github.io/my-project/firmware/my-project.bin", "offset": 0 }],
      "rom": false,
      "before": "default_reset",
      "after": "hard_reset",
      "notes": "Shown when the entry is selected."
    }
  ]
}
```

- Images must be merged (bootloader + partitions + app at offset 0) or split into several `parts`, and must be served from the project's own Pages site (`https://<owner>.github.io/<repo>/…`). Pages sends `Access-Control-Allow-Origin`, which the browser needs.
- `id` must be unique across the catalog. `chip` must match esptool-js names (`ESP32`, `ESP32-S2`, `ESP32-S3`, `ESP32-C3`, …).
- `rom: true` selects ROM mode. `after` is `hard_reset`, `watchdog` or `none`. `before` is `default_reset` or `no_reset`.

Then add the topic (`gh repo edit --add-topic esp-web-flasher`). The entry appears within the hour.

Projects in the catalog now: [bit-fractal-explorer](https://github.com/Elwimen/bit-fractal-explorer), [bit-spectrum](https://github.com/Elwimen/bit-spectrum), [bit-camera](https://github.com/Elwimen/bit-camera), and upstream [ESP-SDR](https://github.com/ESPARGOS/esp-sdr) built from the bit-spectrum fork.

## License

MIT, see [LICENSE](LICENSE). esptool-js is Apache-2.0.
