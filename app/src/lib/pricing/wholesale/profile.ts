// /app/src/lib/pricing/wholesale/profile.ts
//
// What a wholesale price book needs to declare about itself.
//
// A manufacturer prints one book layout and puts several brands on it — Hooker
// Furnishings prints Hooker, Sam Moore and Bradington-Young on the same
// column-transposed grid. So the reusable unit is the LAYOUT, and a vendor is a
// set of parameters against it. Before this seam existed there were three
// near-identical extractor modules, each with its own copy of the money parser,
// the dimension parser and the grid walk.
//
// A profile is CODE, not config: it lives in `vendors/`, it is compiled, and it
// goes through review. That is deliberate. The alternative — a YAML schema
// expressive enough to describe a PDF layout — is a programming language with a
// worse type checker, and CLAUDE.md rule 62 exists because that road ends at an
// RCE surface wearing a config file's clothes. What a DEPLOYMENT configures is
// which vendors it carries and what markup it applies; what a VENDOR fixes is
// its grade ladder and its label spellings, and those are the same for every
// dealer who opens the same book.

import type { PdfTextItem } from "../pdfUtils";

/**
 * WHOLESALE ONLY. An extractor reads the vendor's COST and nothing else.
 *
 * Books print more than cost -- MSRP, MAP, custom-finish columns, suggested
 * retail. None of it is imported as truth, because retail is not a vendor fact,
 * it is a business decision, and it is not ours to make for someone else's shop.
 * Two dealers carrying the same book price differently and both are right.
 *
 * So the deployment configures its own markup, its own discount, whether it
 * honours MAP and at what number. Baking a markup, or storing a printed MSRP as
 * the retail, hard-codes one shop's policy into the product -- exactly the class
 * CLAUDE.md principle 7 exists to stop. Where a book prints several price
 * columns, the profile names the wholesale one and ignores the rest.
 */

/**
 * One rung of a vendor's price ladder.
 *
 * `kind` is DECLARED, never inferred. The import engine used to guess it from
 * the shape of the code — a single letter meant leather, digits meant fabric —
 * and then patch the guess with per-vendor allowlists when a vendor disagreed.
 * Sam Moore and Hooker both ladder fabric as B..J, so under that guess their
 * entire fabric range filed as leather. A vendor that states its own grades
 * cannot be misread, and there is nothing left to patch.
 */
export interface GradeSpec {
  /** Code as stored and displayed: "B", "L1", "NVPR", "Prem 1". */
  readonly code: string;
  readonly kind: "fabric" | "leather";
  /** Display name, when the code alone reads badly ("NVPR"). */
  readonly displayName?: string;
}

/** Maps a labelled row to the field it fills. */
export interface RowSpec {
  /** Field on the parsed product. */
  readonly key: string;
  /** Matched against the row's label cell. */
  readonly match: RegExp;
  /**
   * Values start after a SECOND tab rather than the first. Some books nest a
   * label inside a labelled row, e.g.
   * `COM\t54" PLAIN COM FABRIC Required (Yds.):\t7\t...`.
   */
  readonly deep?: boolean;
  /**
   * The label is printed inside every cell rather than in a label column --
   * `W  30 1/2"\tW  32"` -- so every cell is a value, and `match` is stripped
   * from each. Hooker's April 2026 book prints its overall dimensions this way.
   */
  readonly inline?: boolean;
}

/**
 * An option row the book prints per style.
 *
 * Options are PER STYLE, not per vendor. A book prints a column of option prices
 * beside each frame, and they genuinely differ: an ottoman's contrast welt is not
 * a sofa's, and a side table has neither. Seeding one flat price per vendor --
 * the thing this replaces -- asserts every frame carries every option at one
 * price, which is wrong on almost every row.
 *
 * APPLICABILITY IS IN THE BOOK, and does not need curating. A style does not
 * carry an option when the row is absent from its page, or when its cell holds
 * the book's not-available token. Sam Moore prints the rule on every page:
 * "NOTE: -- means Not Available", and its CONTRAST INSIDE BACK CUSHION row
 * appears on some pages and not others. Read it and the applicability comes
 * free.
 */
export interface OptionSpec {
  /** Matched against the row's label cell. */
  readonly match: RegExp;
  /** Option group as shown to the user ("Cushion Upgrade"). */
  readonly groupName: string;
  /** Option name within the group ("Down Plush"). */
  readonly optionName: string;
  /** How the cell's number applies. Defaults to FLAT. */
  readonly surchargeType?: "FLAT" | "PERCENTAGE" | "PER_UNIT";
  /** Ordering within the group. */
  readonly sortOrder?: number;
  /**
   * Cell values meaning "included, no upcharge" -- distinct from unavailable.
   * Sam Moore writes "N/C"; some books write "STD" or "INCL". A style with one
   * of these HAS the option at zero, which is not the same as not having it.
   */
  readonly includedTokens?: readonly string[];
  /**
   * The option is applied in a different fabric from the body, so the order is
   * not complete until the designer names it.
   */
  readonly requiresTextInput?: boolean;
  readonly textInputLabel?: string;
}

/** One style's resolved option, ready for StyleOptionOverride. */
export interface StyleOption {
  groupName: string;
  optionName: string;
  surcharge: number;
  surchargeType: "FLAT" | "PERCENTAGE" | "PER_UNIT";
  /**
   * The book prints two different zero-cost words and they are NOT the same
   * thing. "Standard"/"Included" means the frame ships with it. "N/C"/"No
   * Charge" means it is a choice the designer makes that happens to cost
   * nothing. Collapsing them tells a customer something is fitted when it is
   * merely free to add.
   */
  isStandard: boolean;
  /**
   * False when the book explicitly marks the option not available on this frame
   * ("--"), as opposed to simply not mentioning it. Kept rather than dropped so
   * the configurator can show it greyed with a reason instead of leaving a
   * designer wondering whether it was missed.
   */
  isAvailable: boolean;
  /** The option needs the designer to name something (which contrast fabric). */
  requiresTextInput: boolean;
  textInputLabel: string | null;
  sortOrder: number;
}

export interface WholesaleVendorProfile {
  /** Stable key. Also the value the upload UI posts as `vendor`. */
  readonly id: string;
  /** Vendor's own name, for humans. */
  readonly label: string;
  /**
   * Lowercase substring to match this vendor against a store's `vendor.name`
   * row when the display label would not -- Hooker's label is "Hooker Custom
   * Upholstery", a store may list "Hooker Furniture". Defaults to the
   * lowercased label. Consumed by the import UI's vendor menu.
   */
  readonly nameMatch?: string;
  /** Ordered ladder, in book order. Order is meaningful: it is tier order. */
  readonly grades: readonly GradeSpec[];
  /** Starts a new style grid. Every line matching it begins a chunk. */
  readonly gridHeader: RegExp;
  /** Grade code this row prices, or null when the row is not a price row. */
  gradeOfRow(label: string): string | null;
  /** Non-price rows worth keeping. */
  readonly rows: readonly RowSpec[];
  /** Cell values meaning "no price at this grade": "--", "N/A". */
  readonly emptyCells: readonly string[];
  /**
   * Grade whose price is also emitted as COM (Customer's Own Material). On the
   * books that have it the row reads "Grade: E and COM", so E and COM are one
   * price, not two.
   */
  readonly comGrade?: string;
  /**
   * Every pattern must appear on a page for it to be treated as a price grid.
   * Books that mix schematic and price pages need this; others leave it unset
   * and every page with a grid header is tried.
   */
  readonly pageRequires?: readonly RegExp[];
  /**
   * Where this vendor's leather prices live.
   *
   * `combined`   — leather is a higher tier of the SAME frame, so both ladders
   *                land on one style.
   * `separate`   — leather is its own style, keyed off the base style number.
   * `none`       — no leather ladder, or no fabric ladder to be separate from.
   *
   * Declared, because it used to be a one-vendor allowlist in the import route.
   */
  readonly leatherPlacement: "combined" | "separate" | "none";
  /**
   * Expand one price column into the SKUs it covers. Default is one SKU per
   * column. Bradington-Young overrides it: a column headed "770/771/772/773/774"
   * with a per-column suffix row "-87" covers five real SKUs that share a frame
   * and a price.
   */
  expandSkus?(itemCell: string, gridLines: readonly string[], column: number): string[];
  // Return [] when a column's SKUs cannot be determined without guessing (a
  // family whose suffix cannot be placed, or whose item list wraps onto the
  // next line). The engine then imports nothing for that column, counts it in
  // stats.columnsUnplaceable, and says so -- a wrong SKU orders the wrong product.
  /**
   * A printed MSRP/retail row, where the book has one.
   *
   * Captured as REFERENCE, never as the deployment's retail. It seeds demo and
   * test data with numbers that look like a real book, and it lets a deployment
   * sanity-check its own markup against what the manufacturer suggests. It is
   * not what a customer is charged: that stays the shop's configured markup,
   * discount and MAP policy. Storing it as retail would decide another
   * business's pricing for them.
   */
  readonly msrpRow?: RowSpec;
  /**
   * Section headings the renderer glues onto the next row's label.
   *
   * The column-aware renderer sometimes concatenates a section heading with the
   * label beneath it, so "CONTRAST TOP ARM or PANEL" arrives as
   * "STANDARD TRIM & AVAILABLE OPTIONSCONTRAST TOP ARM or PANEL". A pattern
   * anchored at ^ then silently misses that row -- Sam Moore's Top Arm option
   * matched 4 styles instead of 66 for exactly this reason, and the shortfall
   * looks like the option genuinely being rare.
   *
   * Declared per vendor because the headings are the book's, and stripped before
   * any label match.
   */
  readonly gluedSectionHeaders?: readonly string[];
  /**
   * Option rows this book prints per style. Omitted entirely for books that
   * price no options -- an empty list is honest, a guessed one is not.
   */
  readonly options?: readonly OptionSpec[];
  /**
   * What a book of this vendor is expected to look like, so a WRONG book -- a
   * new edition with moved labels, a companion catalog, the retail copy -- is
   * refused with a reason instead of parsing to nothing.
   *
   * A profile is written against one edition. Vendors reprint yearly and move
   * labels when they do; without this, the next edition parses to zero styles
   * and the parse reports success. Every field is optional and every violation
   * is an `error` diagnostic on the ParseResult, never a throw -- the route
   * decides the HTTP status, and the coverage script wants the list.
   *
   * Declarative rather than a probe function so the error text can say what
   * was expected ("expected >= 60 styles, got 3") and the coverage report can
   * print it without running vendor code.
   */
  readonly expect?: EditionExpectation;
  /**
   * Read each SKU's name and description from where the words sit on the page,
   * for books whose tab rendering cannot say which column a wrapped line
   * belongs to. Bradington-Young wraps a family's names over several lines, and
   * the renderer merges the last of them into the DESCRIPTION row, so every
   * style on such a page imported the last name fragment as its description.
   *
   * When set, this is the ONLY source of name and description: a SKU missing
   * from the map gets neither, counted in `stats.layoutUnplaced` and warned
   * about, because the rendered row it would fall back to is the one that
   * mixes columns up. Omit a SKU rather than guess its text.
   */
  readonly layoutText?: (items: readonly PdfTextItem[]) => ReadonlyMap<string, LayoutText>;
}

/** A style's name and description, as `layoutText` placed them. */
export interface LayoutText {
  readonly name: string;
  readonly description: string;
}

/** See `WholesaleVendorProfile.expect`. */
export interface EditionExpectation {
  /** Fewer styles than this is the wrong book or the wrong edition. */
  readonly minStyles?: number;
  /**
   * `all`  -- every declared grade code must price at least one style.
   * `some` -- at least one declared grade code must.
   * A new edition that renamed the grade ladder fails `all` on the first page.
   */
  readonly grades?: "all" | "some";
  /** Inclusive page-count range of the book this profile was written against. */
  readonly pageCountRange?: readonly [number, number];
  /**
   * Text that must appear somewhere in the rendered book -- a cover title, a
   * program name. The escape hatch for a vendor whose counts alone cannot tell
   * two books apart.
   */
  readonly bookMarkers?: readonly RegExp[];
}
