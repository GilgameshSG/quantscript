# Synthetic SPX reference candles

The exit-confirmation example uses deterministic synthetic prices generated from fixed constants. The 60 monthly CSVs cover every Monday through Friday from January 2021 through December 2025, including weekday exchange holidays. Each candle opens at the previous close (initial price 4800), uses a midnight UTC timestamp in Unix seconds, and has zero volume.

Regenerate all 60 files from the repository root with Node.js alone:

```sh
node mybacktests/tools/generate-spx-synthetic.mjs
```

The SPX symbol identifies the example input. Actual S&P 500 index levels carry S&P Dow Jones Indices licensing restrictions. FRED’s series notice requires prior written permission for reproduction, so this repository distributes generated prices. See the [FRED SP500 series notes](https://fred.stlouisfed.org/series/SP500) and [FRED terms of use](https://fred.stlouisfed.org/legal/).
