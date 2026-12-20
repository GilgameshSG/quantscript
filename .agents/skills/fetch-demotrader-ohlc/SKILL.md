---
name: fetch-demotrader-ohlc
description: Download OHLC candle data from the DemoTrader candle host (candles.demotrader.net /ohlc, powered by the candle service) and save it as monthly parquet files in mybacktests/ohlc matching the repo dataset's exact structure. Use when asked to fetch, download, or extend OHLC or candle data in the quantscript repo, fill missing months in mybacktests/ohlc, or add a symbol/timeframe to the parquet dataset.
---

# Fetch OHLC data from DemoTrader

Download candles from `https://candles.demotrader.net/ohlc` and write monthly
`{SYMBOL}_{TF}_{YYYY-MM}.parquet` files into `mybacktests/ohlc/`.

Available symbols: `GET https://candles.demotrader.net/symbols` (46 listings —
forex `EURUSD`/`GBPUSD`/`USDJPY`..., metals/energy `XAUUSD`/`XAGUSD`/`USOIL`/
`UKOIL`, crypto `BTCUSD`/`ETHUSD`/`SOLUSD`..., indices `US500`/`NDX100`...,
US stocks `AAPL`/`TSLA`/`NVDA`...). Check the live list before assuming a
symbol exists.

## Run

```bash
node mybacktests/tools/fetch-ohlc.mjs \
  --symbol XAUUSD --timeframe 15m --from 2026-09 --to 2026-11
```

| Flag | Meaning |
|---|---|
| `--symbol`, `--timeframe` | Listing and bar size. Timeframe is case-sensitive (`1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`, `1w`, `1M` — `1M` is the month, `1m` the minute) |
| `--from`, `--to` | Inclusive month range as `YYYY-MM` |
| `--out <dir>` | Output directory (default `mybacktests/ohlc`) |
| `--force` | Re-download months whose parquet already exists (default: skip them) |

Run from the repo root. Prints one line per month (`WROTE` / `SKIP` / `EMPTY`)
plus a summary. The script pages the API, splits bars into calendar months,
sorts ascending, and conformance-checks every written file before finishing.

## Output structure (must match the shipped dataset)

Each file mirrors the convention of existing months such as
`mybacktests/ohlc/XAUUSD_15m_2026-10.parquet`:

- Columns: `timestamp` INT64 + `open`/`high`/`low`/`close` DOUBLE, all
  OPTIONAL — **no volume column** (the API has no volume field by design)
- Footer `key_value_metadata`: exactly `symbol` and `timeframe`
- Filename is the loader contract: `{SYMBOL}_{TF}_{YYYY-MM}.parquet`
- Rows ascending by `timestamp` (bar open, Unix seconds UTC)

The script writes this schema directly with `hyparquet-writer` and verifies
schema, footer, and row count after writing — a non-conforming file is refused,
not kept. Do **not** route these downloads through
`mybacktests/tools/csv-to-parquet.mjs`: it emits a `volume` column, marks
`timestamp` REQUIRED, and copies CSV comment lines into the footer, so its
output does not match the shipped months.

## API contract (the candle service)

Full reference: `https://candles.demotrader.net/docs`.

`GET https://candles.demotrader.net/ohlc?symbol=&timeframe=&from=&to=&limit=`

- Bar shape: `{ t, datetime, o, h, l, c }` — `t` is bar open in **Unix
  seconds** (UTC); `datetime` is a display label only. No volume field.
  `values` comes back newest-first unless `order=asc` (display only; it never
  changes which bars are selected).
- Bounds take bare Unix seconds (millisecond-scale values are refused) or
  date-time strings.
- `limit` caps at 5000 per request (beyond that is a 400). Which bars it
  selects depends on the bounds (the service's case map):
  - `from`+`to`+`limit` (what the script uses): strict and **span-limited** —
    the window is `limit` bar-sized slots ending at `to`, floored at `from`.
    Weekend/session gaps occupy span without producing bars, so page backward
    in `limit`-slot steps and **terminate on coverage, never on row count**.
  - `to`+`limit`: the newest `limit` bars at or before `to`.
  - `from`+`limit`: the earliest `limit` bars at or after `from`; the response
    carries `has_more` and `end_cursor` for forward paging.
  - `from`+`to` without `limit`: whole range, up to the 5000 default cap.
- Empty `values` with `status: "ok"` means "no bars in the requested window" —
  a gap is a real answer, not an error. The current month is partial while it
  runs; re-run with `--force` after month end for the complete set.
- Errors: `{"status":"error","error":{"field","code","message"}}` with codes
  `invalid` | `unknown_symbol` | `unsupported` | `unavailable` | `internal`.
  Branch on `code`, never on the message text. TwelveData spellings
  (`interval`, `start_date`, `outputsize`, ...) are refused as `unsupported`
  by design — use `timeframe`/`from`/`to`/`limit` only.
