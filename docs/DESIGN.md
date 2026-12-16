# Holt — Design System

How the UI stays one product instead of two design eras. Read this before
building any back-office page. Reference implementation:
`src/app/(dashboard)/app/admin/email/EmailQueueView.tsx`.

## The shell (don't re-create it)

The back-office runs inside `AppShell` (`components/navigation/AppShell.tsx`):
left sidebar (`AppSidebar`) + slim top bar (`AppTopbar`) + a single content
container (`mx-auto max-w-screen-xl px-4 py-6`). **Pages must NOT set their own
container/max-width/padding** — the shell owns it. A page's root is a plain
`<div>`; it starts with a `PageHeader`.

## Primitives (use these — don't hand-roll)

| Need | Use | Import |
|---|---|---|
| Page title + actions | `PageHeader` | `@/components/ui/PageHeader` |
| Any button | `Button` (`primary` / `secondary` / `outline`, `sm`) | `@/components/ui/button` |
| Status pill | `Badge` (`neutral`/`success`/`warning`/`danger`/`info`) | `@/components/ui/badge` |
| Card container | `Card` + parts | `@/components/ui/card` |
| Modal | `Modal` | `@/components/ui/Modal` |
| Tabs | `Tabs` | `@/components/ui/tabs` |
| Form fields | `form/*` (`FormInput`, `FormDropdown`, …) | `@/components/form/*` |
| Data tables | `PaginatedTable` / `TableWithFilters` | `@/components/table/*` |

## Tokens

Brand colors are the `brand-*` tokens only (`brand-navy`, `brand-blue`,
`brand-gold`, `brand-linen`, `brand-gray`, `brand-black`, `brand-stripe`,
`brand-accent-blue`, `brand-accent-gray`), driven by `AppSettings.theme` via
`themeToCssVars()` so a tenant re-skins without code. **Never hardcode hex.**
Fonts: serif = Minion Pro (`font-serif`), sans = Myriad Pro — headings are
serif.

## Page recipe

```tsx
export function ThingView() {
  return (
    <div>
      <PageHeader title="Things" subtitle="..." actions={<Button>New</Button>} />
      {/* content: Cards, a table, form/* fields */}
    </div>
  );
}
```

## The rule (enforced)

**No raw `<button>`, `<input>`, `<select>`, or status `<span>` where a primitive
exists.** Headings go through `PageHeader`, not ad-hoc `<h1>`. This is the single
discipline that keeps the app cohesive; it's the lint/review gate added in U2.
The audit (2026-06-04) found only ~56% primitive adoption and a self-inflicted
regression in newer pages — this rule is the fix.

## Migration status (U2 sweep)

Cohered to the system: `EmailQueueView` (reference). Remaining visible pages
(comments moderation, helpdesk, scheduling, sales/customers, reports hub) convert
opportunistically as touched, highest-traffic first. The 200+ page long tail is
not hand-migrated — it inherits the shell automatically and converts when worked.

## Report pages

Every report page is laid out the same way (the owner, 2026-12-16): first an
overview of the key numbers, then the graphs, then the report data, which can
be drilled into at every level.

### Order, top to bottom

1. **Title and actions.** `PageHeader`: the serif title, a subtitle line saying
   what the figures are and their date ("On hand at cost, as of Dec 15,
   9:00 am"), and Print and Download Excel in `actions`, on the right.
2. **Filters**, hidden when printing. The report opens on a sensible default
   and loads without a Run press. See "Filters" below.
3. **Overview.** Three to six stat tiles with the numbers the report exists to
   answer.
4. **Charts.** One or two.
5. **Data.** Tables that can be drilled at every level.
6. **Notes.** A short paragraph under the data on what is counted and what is
   left out.

Work lists (orders to complete, follow-ups, stale quotes) are things to act
on, not analysis. They get tiles and the list, and need no chart.

### Filters

- Pickers are multi-select tap chips, never a fixed comparison. The buyer picks
  one or more departments, and an "All" chip clears the pick (owner: "I should
  be able to select a department or multiple and then see the vendors under
  that"). A comparison lets the buyer pick one or more seasons on each side.
- A pick narrows everything on the page together: tiles, charts, attention
  lists, the table and the Excel download.
- Quick ranges are buttons beside the date pickers: Last 12 months (the
  default), YTD, This month, Last month. Work them out from the browser's
  local date, never from `toISOString()`, which is UTC and is already
  tomorrow on a US evening.

### Overview tiles

- One shared tile everywhere, `KpiCard` from `@/components/report`, with no
  page-local variants: a white card, an uppercase gray label, a large serif
  value, an optional sub line, an optional comparison against last year with
  an up or down mark, and an optional link.
- From 1280px up, the tiles sit in one row. Below 1280px (an upright iPad with
  the sidebar is 1024px), show three to a row: six tiles in one row there cut
  a seven-figure amount off ("$1,234," for $1,234,567). With more than four in
  a row, use `size="compact"`.
- The label states the basis, e.g. "On hand at cost" or "On hand at retail".
  The sub line holds units or context.
- When the table is drilled, the tiles show that scope.
- A tile with detail behind it can be tapped and opens the same list as the
  matching number in the table.

### Charts

- Every analysis report has one or two charts under the tiles (owner: "people
  love them some visuals"), drawn from the rows the table is showing at
  whatever level is drilled.
- Each chart sits in a `ChartCard` with a Download PNG button, since buyers
  put charts into presentations.
- For a merchandise report the default pair is horizontal bars, top 12: net
  sales against the same dates last year (navy beside light gold), and on
  hand plus on order at cost, stacked (navy and gold).
- Below 1280px, charts stack. Side by side there, twelve bars are too thin to
  read.
- Brand colors only, read from the theme tokens in one shared module that
  every chart imports, never hex: a store re-skins through `AppSettings.theme`
  (default values in `src/styles/globals.css`). `brand-navy` is this year or
  the current period. `brand-gold` is last year or the comparison. Gold at 45%
  opacity is a comparison bar beside navy. Each store keeps one color across
  every chart.
- Keep lines few: two or three series, and this year against last by default.
  The owner found a seven-line chart hard to read. Anything else goes in the
  Excel download.
- A seasonal comparison has at most four lines. For each side, a solid on-hand
  line (received less sold) and a dashed running-sold line, both at cost.
- State the basis in the title ("On Hand and On Order at Cost, by
  Department") or on the axis ("At cost"). Every series on an axis shares one
  basis; never mix cost and retail. Estimates and projections say so in the
  legend ("Stock 2026 (est.)", "Projected 2026").
- Use horizontal bars for named groups such as departments and vendors, so the
  names read down the side. Use lines for time.
- Draw the charts from the same rows as the table, so they agree with it.

### Data and drill-down

- Every number can be opened to show what is behind it, at every level,
  totals included (owner: "if I click on a column total I want to see
  details"). There are two ways to do this:
  - **Drill the table.** A row opens the level below it, and the bottom level
    opens onto its items. This happens either in place with a chevron, with
    the levels chosen in any order, or one level at a time with a breadcrumb
    such as `All › Furniture › Sofas`, whose crumbs step back out. Always show
    where you are: the breadcrumb, or the levels in the first column header
    ("Department › Category › Vendor").
  - **Tap a number.** The figure is a link that opens the list behind it in a
    new tab, and that list has its own Print and Excel.
- The list behind a number adds up to that number to the cent. Build it with
  the same query rules as the figure (`docs/domains/reporting.md`), and test
  that it does. A row's drill-down follows the row's own rules: on hand is the
  free stock `freePositionSql` (`lib/inventory/allocation.ts`) picks, with
  below-zero positions netted and customer-hold places left out; on order
  counts each PO line as ordered less received, never below zero, so an
  over-received line owes nothing instead of cancelling another line's
  units.
- A long item list shows the largest 250 on screen, says how many are left,
  and puts all of them in the Excel.
- Hide rows that are all zero (owner: "just noise or old classifications").
- Right-align numbers with tabular figures. The header row is linen
  (`brand-linen`), and the total row goes in the table footer. A table that
  scrolls keeps its header and total row in view and prints at full length.
- Columns sort by value, not by the formatted text.
- Avoid horizontal scrolling at iPad width. Show a lean set of columns and put
  the rest in the Excel. A secondary field can sit in small gray text under
  the main one (the department under the vendor) instead of taking a column.
- When there is nothing to show, use a dash on the page and a blank cell in
  Excel.
- A date-only value, stored as midnight UTC, is shown through `parseLocalDate`
  (`lib/dateUtils.ts`). `new Date(value)` shows it as the day before in US
  time zones: a Dec 15 sale reads "last sold Dec 14".

### Attention lists

Cards such as running thin, dead money and hidden demand count and total
their whole list. A count or total that summarises a list comes from the whole
list, never from the rows on screen. A card that counted only the five items
it showed said "5 products" of dead money when one department alone had
several hundred.

- A card shows its first five items.
- "See all" opens the full list under the cards, with a total row that matches
  the card's figure.
- Each item opens its stock by store and location.

### Print and Excel

- Every report has both. Excel replaces CSV.
- Print is landscape, scaled to fit, with the sidebar, top bar, filters and
  buttons hidden.
- A pure, tested function builds the Excel tabs. The first tab is the table's
  rows with a total row; the charts are drawn from those rows, so it is their
  data too. Each other table on screen gets its own tab, and so does a chart
  drawn from anything else. Numbers are numeric cells, money
  is to the cent, percentages are numbers of percent (52.3), and total rows
  are included. The download follows the current filters and drill scope
  (write the scope in a column). Text cells still go through
  `neutraliseFormulaCell` (`docs/domains/reporting.md`, "CSV exports
  neutralise formula cells").

### Touch and look

- Design for iPad Pro first. Every control, row chevron and sortable header is
  at least 44px tall. A 24px expand control keeps a 44px tap target with
  negative margins, so it takes no more room. Check at 1024×1366.
- Brand tokens only, with serif headings.
- Every money label says "at cost", "at retail" or "net sales". For stock,
  show cost first (owner: buyers want cost, not quantity). Label estimates and
  projections as such on the page.
