# metal-prices

Daily metal prices in Turkish lira per kilogram, as a JSON file the storefront's price table reads.

- **Prices:** the official LME cash settlement of copper, aluminium, zinc, lead, nickel and tin (USD per ton), and the
  German brass and bronze prices (EUR per 100 kg), from [Westmetall](https://www.westmetall.com/en/markdaten.php).
  Westmetall publishes them a day late.
- **Rates:** the Turkish central bank's (TCMB) selling rates of the same day; on a day without rates, the last earlier
  day's.
- **Schedule:** GitHub Actions runs `npm run update` at 08:07 and 20:07 Turkey time and commits `data/` when something
  changed. It can also be run by hand (Actions → Update prices → Run workflow).

## Files

| File | What it is |
|---|---|
| `config.json` | The metals (Westmetall field, name, source, unit), the days of the low–high range, the largest allowed daily move, the decimals |
| `scripts/update.ts` | Reads the prices and rates and writes `data/` (Node 24, no packages) |
| `data/prices.json` | The table: one row per metal |
| `data/rates.json` | The TCMB rates already read, so each day is asked for once |

## data/prices.json

```json
{
  "updatedAt": "2026-11-27T17:07:12.000Z",
  "days": 30,
  "rows": [
    {
      "key": "copper",
      "name": "Bakır",
      "source": "LME",
      "date": "2026-11-26",
      "price": 606.57,
      "change": 2.31,
      "low": 588.1,
      "high": 621.4,
      "exchangePrice": 11965,
      "exchangeUnit": "USD/t",
      "currency": "USD",
      "rate": 50.6955
    }
  ]
}
```

- `price`, `low`, `high`: lira per kilogram; `low` and `high` over the `days` before `date`.
- `change`: percent against the price of the previous trading day, in lira.
- `exchangePrice` / `exchangeUnit`: the price as Westmetall gives it; `rate`: the lira rate it was turned with.

A table that cannot be read, or a metal that moved more than `maxDailyChange` percent in a day, fails the run: the last
good file stays and GitHub mails the repository's owner.
