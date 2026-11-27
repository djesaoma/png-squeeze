[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/djesaoma/png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/djesaoma/png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

[Bounty page](https://make.fun/bounty/png-squeeze-01-run-20261127)

Losslessly recompresses PNGs using an independent decoder, exact colour-type reduction, minimum signed-byte row filters, and deterministic zlib trials at levels 9 and 6. RGB values under transparent pixels are preserved. Each trial uses default, filtered, or Huffman-only compression; the smallest stream wins. Palette images try first-seen and sorted RGBA entry orders and retain the smaller complete PNG.

Run with Node 22.18 or newer; no dependencies or installation:

```sh
node main.ts
```

Reads `/input/<id>/image.png` and creates `/output/<id>/image.png`. Override the roots with `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`. On Node 22.6–22.17, use `node --experimental-strip-types main.ts`.

Practice verification: 8/8 accepted and pixel-exact, including transparent RGB; 26 synthetic decoder cases passed. Two runs produced identical files. Total output was 606,838 bytes versus the house baseline's 708,151 bytes, with mean scores 622.1950 and 420.3991 respectively. Single-CPU runs took 9.239 and 9.697 seconds, with peak RSS 161,764 KiB. Measurements used the locally available Node 24.22.1; Node 22 was not available locally.
