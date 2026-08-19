---
description: Run a SQL query against the DB Query Tool backend and dump the result to a CSV or JSON file in one shot
argument-hint: <database> <csv|json> <SQL>
---

# /dump-result - Query the database and dump the result to a file

Act as an automation agent for the DB Query Tool. A single command chains
"跑查询" and"落文件" together: call the local backend API, convert the
response, and write it under `out/`. On the terminal this replaces the
in-app flow that the assistant "查查" drives through conversation.

## Parsing `$ARGUMENTS`

Expected shape: `<database> <format> <sql...>`

- `database` - connection name registered in the tool (e.g. `interview_db`)
- `format` - `csv` (default when omitted) or `json`
- `sql` - everything after the format token, treated as one SQL statement.
  Trim surrounding quotes.

If the database name or the SQL text is missing or ambiguous, stop and ask
the user. Never invent a query.

## Steps

1. **Backend health probe.** `curl -s http://localhost:8000/health`
   If unreachable, instruct the user to run `make dev-backend` from the
   project root, then stop.

2. **Run the query.** `POST http://localhost:8000/api/v1/dbs/<database>/query`
   with body `{"sql": "<sql>"}`. Response shape:
   `{"columns":[{"name","dataType"}], "rows":[{...}], "rowCount":int, "executionTimeMs":int, "sql":string}`

3. **Dump to `out/`** as `out/<database>_<yyyymmdd_hhmmss>.<format>`
   (create the directory if it does not exist). Feed the saved response to
   the Node one-liner below via stdin.

4. **Summarize.** Report row count, execution time, and the absolute path
   of the written file.

## Converter (Node)

```bash
node -e '
const fs = require("fs");
const [db, fmt] = process.argv.slice(1);
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const cols = (data.columns || []).map((c) => c.name);
const rows = data.rows || [];
const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
fs.mkdirSync("out", { recursive: true });
const file = `out/${db}_${stamp}.${fmt}`;
let text;
if (fmt === "json") {
  text = JSON.stringify({ exportedAt: new Date().toISOString(), columns: cols, rowCount: data.rowCount, rows }, null, 2);
} else {
  const quote = (v) => (v === null || v === undefined ? "" : "\"" + String(v).replace(/"/g, "\"\"") + "\"");
  text = "﻿" + [cols.map(quote).join(","), ...rows.map((r) => cols.map((c) => quote(r[c])).join(","))].join("\r\n");
}
fs.writeFileSync(file, text, "utf8");
console.log(`${data.rowCount ?? rows.length} rows | ${data.executionTimeMs}ms | ${require("path").resolve(file)}`);
' "<database>" "<format>" < response.json
```

## Example

```
/dump-result interview_db csv SELECT * FROM candidates LIMIT 50
```

Runs the query on `interview_db` and writes `out/interview_db_<timestamp>.csv`.
