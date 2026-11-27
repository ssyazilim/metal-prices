// Reads the metal prices from Westmetall, turns them into Turkish lira per kilogram with the Turkish central bank's
// (TCMB) selling rates and writes data/prices.json for the storefront's price table. A table that cannot be read, or a
// price that moved more than config.maxDailyChange percent in a day, stops the run and leaves the last good file
import { mkdir, readFile, writeFile } from "node:fs/promises";

type Currency = "USD" | "EUR";
type Metal = {
  key: string;
  name: string;
  source: string;
  field: string;
  currency: Currency;
  unit: string;
  toKg: number;
};
type Config = { days: number; maxDailyChange: number; decimals: number; metals: Metal[] };
type Rates = Record<Currency, number>;
type Day = { date: string; value: number };

const WESTMETALL = "https://www.westmetall.com/en/markdaten.php";
const TCMB = "https://www.tcmb.gov.tr/kurlar";
const HEADERS = { "User-Agent": "metal-prices (GitHub Actions, twice a day)" };
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DATE = /^(\d{1,2})\. ([A-Za-z]+) (\d{4})$/;

const readJson = async <T>(path: string, fallback: T): Promise<T> => {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return fallback;
  }
};
const writeJson = (path: string, value: unknown) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

const config = await readJson<Config | undefined>("config.json", undefined);
if (!config) throw new Error("config.json is missing or not valid JSON");
// The runs are at 05:07 and 17:07 UTC, when the date is the same in Turkey
const today = new Date().toISOString().slice(0, 10);
const shiftDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const round = (value: number) => Number(value.toFixed(config.decimals));

// A missing page (TCMB on a day without rates) is undefined; any other failure stops the run
const fetchText = async (url: string): Promise<string | undefined> => {
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
};

// "26. November 2026" → "2026-11-26"
const toIsoDate = (value: string) => {
  const [, day, month, year] = DATE.exec(value) ?? [];
  const index = MONTHS.indexOf(month ?? "");
  if (!day || index < 0) throw new Error(`Unknown date "${value}"`);
  return `${year}-${String(index + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
};

const cellText = (cell: string) =>
  cell
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .trim();

// A Westmetall table page lists one price a day for a year, newest first: the date, then the price (the LME pages add
// the 3-month price and the stock after it). Days without a price ("-") are left out
const readTable = async (field: string, year?: number): Promise<Day[]> => {
  const url = `${WESTMETALL}?action=table&field=${field}${year ? `&year=${year}` : ""}`;
  const table = (await fetchText(url))?.match(/<table[\s\S]*?<\/table>/)?.[0];
  if (!table) throw new Error(`No table on ${url}`);
  return [...table.matchAll(/<tr[\s\S]*?<\/tr>/g)]
    .map(([row]) => [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(([, cell]) => cellText(cell ?? "")))
    .filter(([date]) => DATE.test(date ?? ""))
    .map(([date, value]) => ({ date: toIsoDate(date ?? ""), value: Number((value ?? "").replace(/,/g, "")) }))
    .filter((day) => Number.isFinite(day.value) && day.value > 0);
};

// The newest price and every price in the days before it; early in January the year's page is short, so the year
// before is read too
const readDays = async (field: string): Promise<Day[]> => {
  const days = await readTable(field);
  const oldest = days.at(-1)?.date;
  if (!oldest || oldest > shiftDays(days[0]?.date ?? today, -config.days)) {
    days.push(...(await readTable(field, Number((days[0]?.date ?? today).slice(0, 4)) - 1)));
  }
  const newest = days[0];
  if (!newest || days.length < 2) throw new Error(`No prices for ${field}`);
  return days.filter((day) => day.date >= shiftDays(newest.date, -config.days));
};

// TCMB's selling rates for a day, kept in data/rates.json so each day is asked for once. On a day without rates
// (weekends, holidays) the last earlier day's rates stand; today's are kept only when they are today's own, since
// TCMB publishes them at 15:30
const rates = await readJson<Record<string, Rates>>("data/rates.json", {});
const selling = (xml: string, code: Currency) => {
  const block = xml.match(new RegExp(`CurrencyCode="${code}"[\\s\\S]*?</Currency>`))?.[0];
  const value = Number(block?.match(/<ForexSelling>([\d.]+)<\/ForexSelling>/)?.[1]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`No ${code} selling rate in the TCMB file`);
  return value;
};
const ratesFor = async (date: string): Promise<Rates> => {
  const known = rates[date];
  if (known) return known;
  for (let back = 0; back < 10; back++) {
    const [year, month, day] = shiftDays(date, -back).split("-");
    const xml = await fetchText(`${TCMB}/${year}${month}/${day}${month}${year}.xml`);
    if (!xml) continue;
    const found = { USD: selling(xml, "USD"), EUR: selling(xml, "EUR") };
    if (back === 0 || date < today) rates[date] = found;
    return found;
  }
  throw new Error(`No TCMB rates on or before ${date}`);
};

const rows = [];
for (const metal of config.metals) {
  const days = await readDays(metal.field);
  const priced: (Day & { price: number })[] = [];
  for (const day of days) {
    const rate = (await ratesFor(day.date))[metal.currency];
    priced.push({ ...day, price: day.value * metal.toKg * rate });
  }
  const [latest, previous] = priced;
  if (!latest || !previous) throw new Error(`No prices for ${metal.name}`);

  // The exchange price is checked, not the lira price, so a jump in the exchange rate does not stop the run
  const move = Math.abs(latest.value / previous.value - 1) * 100;
  if (move > config.maxDailyChange) {
    throw new Error(`${metal.name} moved ${move.toFixed(1)}% in a day (${previous.date} → ${latest.date})`);
  }

  const prices = priced.map((day) => day.price);
  rows.push({
    key: metal.key,
    name: metal.name,
    source: metal.source,
    date: latest.date,
    price: round(latest.price),
    change: round((latest.price / previous.price - 1) * 100),
    low: round(Math.min(...prices)),
    high: round(Math.max(...prices)),
    exchangePrice: latest.value,
    exchangeUnit: metal.unit,
    currency: metal.currency,
    rate: (await ratesFor(latest.date))[metal.currency],
  });
  console.log(`${metal.name}: ${latest.date} ${round(latest.price)} TL/kg`);
}

// Only the rates of the days a run can still need are kept
for (const date of Object.keys(rates)) if (date < shiftDays(today, -(config.days + 15))) delete rates[date];
// data/ is not in the repository until the first run writes it
await mkdir("data", { recursive: true });
await writeJson("data/rates.json", Object.fromEntries(Object.entries(rates).sort(([a], [b]) => a.localeCompare(b))));

// A run that finds nothing new leaves the file as it is, so there is nothing to commit
const current = await readJson<{ rows?: unknown }>("data/prices.json", {});
if (JSON.stringify(current.rows) === JSON.stringify(rows)) {
  console.log("No new prices");
} else {
  await writeJson("data/prices.json", { updatedAt: new Date().toISOString(), days: config.days, rows });
}
