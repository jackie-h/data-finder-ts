# er-diagram

A viewer for data-finder models and mappings: Mermaid diagrams generated from the model and mapping markdown, as static HTML.

- **Full model**: a flowchart with a clickable box per model file, an ER-style class diagram per file (UML inheritance, associations with
  multiplicities, attributes as `Name  Type  [mult]  PK` columns), and one diagram with every class.
- **Per mapping**: the same views restricted to the classes the mapping maps, plus the database: a flowchart with a box per schema, a
  table diagram (PK/FK) per schema, and one with every table.
- **SQL queries**: a class mapped to a query written as SQL (a `Query` section of a mapping, data-finder >= 0.1.21) is drawn as a query, in a
  pseudo-schema named "SQL queries", with its columns, PK and the associations to and from it. A dotted line runs from each table or query it
  reads to it, and hovering the box shows the class, the milestoning scheme, what it reads and its SQL. The database flowchart counts the queries
  apart from the tables and shows the reads as a dotted arrow between schemas.
- Hover an attribute or column for its description; click a dashed stub box to open the page that owns it.

## Use

```bash
uv sync
npm ci --prefix er-diagram
npm run generate --prefix er-diagram     # writes er-diagram/out/ (open out/index.html)
npm test --prefix er-diagram             # viewer tests (node:test, they run the export too)
```

## Install

It is published to npm as `data-finder-er-diagram`, with a command of the same name:

```bash
npm i -D data-finder-er-diagram
# write the JSON the diagrams are drawn from (needs Python with data-finder[markdown]>=0.1.18)
python -m mapping_markdown.export_json --config er.config.json --out er-out/data.json
npx data-finder-er-diagram --config er.config.json --data er-out/data.json --out er-out
```

The pages load mermaid from the `node_modules` that holds it, by a path relative to the output folder, so generate them where
`node_modules` stays reachable (the default `out` beside the config is fine), or copy `mermaid/dist/mermaid.min.js` next to them.

## How it fits together

1. data-finder's `mapping_markdown.export_json` (in the Python data-finder repo, so there is always a way to get the model and mappings as JSON)
   parses the markdown with the project's own loaders and writes `out/data.json`: classes, properties, associations, tables, columns and joins.
   The markdown format has one definition; nothing here re-parses markdown.
2. `generate.mjs` draws that JSON (`data.mjs` loads it, `common.mjs` has the palettes and the HTML page template).

`data-finder.config.json` says what to show: `models` (the full model) and `mappings` (each gets a mapped-model and a database diagram).
`dir` is a folder relative to the config, or `python:<package>` for an installed package's folder (here the unpacked `data-finder-specs`, whose
`models/` and `mappings/` are the markdown the e2e tests run on; `npm run export` fetches it first). Other keys: `title`, `out`, `attrs` (limit attributes shown), `acronyms`.

## Data-finder version

The export needs `mapping_markdown.export_json`, which first shipped in data-finder 0.1.18, and the root `pyproject.toml` requires `data-finder[markdown]>=0.1.20`, which also draws a property mapped through other tables.
The JSON is defined by that package: if it changes there, update `data.mjs` and `generate.mjs` to match.

CI (`.github/workflows/ci.yml`, job `er-diagram`) runs the tests, builds the diagrams and uploads `er-diagram/out` as the `er-diagrams` artifact.
