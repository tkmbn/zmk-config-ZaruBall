# ZaruBall Configurator

A local web app for editing ZaruBall's keymap and settings in the browser, then committing, pushing, and fetching and flashing the built firmware.

```bash
python3 tools/configurator/server.py
```

The browser opens to http://127.0.0.1:8765 (it is reachable only from this Mac). It uses only the Python standard library. For builds and firmware downloads it calls the [GitHub CLI](https://cli.github.com/) (`gh`) logged in with `gh auth login`.

## What you can do

| Tab | What it edits |
| --- | --- |
| キー割り当て (key bindings) | The bindings of each layer in `config/ZaruBall.keymap`. Changes to the Mouse layer are copied to the AML layer automatically |
| 数値設定 (number settings) | The `#define` values at the top of the keymap (trackball speed, inertia, AML), and behavior timings such as hold-tap |
| AML 除外キー (AML excluded keys) | `excluded-positions` (keys that do not exit AML when pressed) |
| .conf | The `CONFIG_*` entries in `config/ZaruBall.conf` and `config/ZaruBall_right.conf` (edit, add, delete) |
| コミット・ビルド (commit & build) | Diff, commit (optionally to a new branch), push, GitHub Actions results, firmware download, and flashing to the board |

- "ファイルに保存" (Save to file, or ⌘S) rewrites only the changed parts of each file. Comments and other lines are left as they are. Only a layer whose bindings changed is reformatted, with keys aligned by their physical position.
- Firmware is downloaded to `~/Downloads/ZaruBall-firmware/<artifact-name>/`.
- To flash, double-click the reset button on the microcontroller so it mounts as a drive, then press the flash button.
- Bindings saved to the keyboard with ZMK Studio take priority over the keymap file. To use the file's contents, run "Restore Stock Settings" in Studio.
