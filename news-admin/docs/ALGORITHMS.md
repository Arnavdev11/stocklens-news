# News Admin - exact rules and algorithms

## Categories

Only the six Phase 1 categories exist: Order Wins, Acquisitions, Mergers & JVs, Fundraising, Management Changes, Credit Ratings (`app/core/categories.mjs`, taken from Phase 1's `shared/edition.js`).

| Heading / Category value (after removing numbering like "1.", case, extra spaces; "&" = "and") | Result |
|---|---|
| Order Wins / New Projects, Order Wins, Order Win, New Projects, Orders | Order Wins |
| Acquisition / Strategic Investment, Acquisitions, Acquisition, Strategic Investment | Acquisitions |
| Merger / Demerger / JV, Mergers & JVs, Merger, Mergers, Demerger, JV, Joint Venture | Mergers & JVs |
| Fundraising / OFS / Preferential Issue / Buyback, Fundraising, Fund Raising | Fundraising |
| Management / Board Changes, Management Changes, Board Changes, Management | Management Changes |
| Credit Rating, Credit Ratings, Ratings, Rating | Credit Ratings |
| Expansion / Capex, Expansion, Capex, Capacity Expansion | **held back** (listed in the import report; never imported) |
| Other, Others, Other News, Other Announcements, Other Updates, Miscellaneous | **held back** |
| anything else | **unknown**: reported; its items are not imported; nothing is guessed |

Held-back items are never placed under one of the six categories, in any kind of import.

## Word document (.docx)

- Title = the first non-empty, non-heading paragraph. If it contains a date such as "9 December 2026", that date is suggested as the edition date (the owner can override it).
- The subtitle "Short, category-wise summary | Duplicate announcements consolidated" is preview-only and ignored.
- A heading is a paragraph that is not a Word list item. If it maps to a category, the Word list items that follow become items of that category, with their wording kept exactly; only leading and trailing spaces are removed. Tracked deletions are ignored, and tabs and line breaks become spaces.
- Paragraphs that are neither a known heading nor a list item are reported and not imported. Unknown headings (numbered like "2. Dividends", or with a Heading style) are reported, and the items under them are not imported.
- Refused files: macros (`vbaProject.bin`), encrypted files, ZIP64, more than 25 MB, more than 5,000 parts, more than 96 MB uncompressed, or any part larger than 32 MB.
- The owner's sample `Corporate_Announcements.docx` gives 47 items: 9 / 5 / 7 / 13 / 10 / 3. (An earlier count of 46 was an addition slip; the per-category counts were always these.)

## Spreadsheet (.xlsx first sheet, or .csv UTF-8)

- Header row = the first non-empty row. Columns are matched case-insensitively:
  - Headline (or News / Text / Summary / Announcement / Item): **required**.
  - Company: optional.
  - NSE Symbol (or Symbol / NSE / Ticker): optional.
  - Category: optional.
  - Source (or Source Reference / Reference / Link / URL): optional.
  - Date (or Edition Date): informational.
- Other columns are ignored, with one note listing them.
- **Batch category overrides the file's Category column.** Every row gets the category chosen for the import. A row whose Category column names a different category, or an unrecognised one, gets a visible note.
- Exception: a row whose Category column names a held-back category (Expansion / Capex, Other) is held back, not overridden, so it is never misclassified.
- At most 2,000 rows. A row without a headline is skipped and reported.

## Pasted text and typed items

- Each non-empty line is one item, in the batch category.
- A leading list marker is removed and noted on the item: "1.", "2)", "-", "*", "•", "–".
- A line that is just a category heading is skipped and noted. A held-back heading holds back the lines after it, up to the next heading.
- A typed item is treated as pasted text containing exactly that item.

## Company name

`extractCompany(headline)` (`app/core/company.mjs`) returns text **literally at the start of the headline**, never anything else:

| Pattern | Confidence |
|---|---|
| `<name> – <rest>` (en dash or em dash) or `<name>: <rest>` | high |
| `<name> \| <rest>` or `<name> - <rest>` | medium |

The candidate is rejected (no company) if it:
- has more than 8 words;
- does not start with a capital letter, a non-Latin letter or a digit;
- ends with a sentence full stop (except Ltd., Inc., etc.);
- is a bare number or percentage;
- is a generic word such as "Update" or "Order Win".

If nothing qualifies, the company is empty. It stays editable and is **never required** for approval or signing.

## Rights

The five statuses are: `own-wording`, `public-filing`, `licensed`, `needs-check` (the default for every new item) and `not-cleared`.

**Approval is blocked when:**
- the status is `needs-check` or `not-cleared`;
- the status is `licensed` and no licence or permission evidence is recorded;
- the status is `own-wording` or `public-filing`, a source excerpt has been pasted, and the item copies 8 or more consecutive words from it. This is the same 8-word rule as the web News Admin.

**For `public-filing`, a permanent warning reminds the owner** that a public filing is not permission to republish, and that the wording must be independently written. If no source reference is recorded, there is a further warning (the reference itself is optional).

**Signing re-checks every rule** for every included item.

## Duplicates

Text is normalised to its words: Unicode NFKC, lower-case, with punctuation and spacing ignored.

- **Exact duplicate, same edition date:** approval of **both** copies is blocked until one is rejected.
- **Exact duplicate on another date** within 30 days: warning.
- **Similar on the same date:** same company, same category, and Jaccard similarity of word sets of 0.6 or more: warning.

## document_sha256 (Phase 1 field, traceability)

Each item records its source as `{kind, sha256}`:

| kind | sha256 of |
|---|---|
| `docx` | the .docx file bytes as read from disk |
| `xlsx` | the .xlsx file bytes |
| `csv` | the .csv file bytes |
| `text` | the UTF-8 bytes of the pasted text after converting CRLF and CR to LF (nothing else changed); for a typed item, its text |

For the approved items of an edition:
1. If all come from **one** source and it is `docx`, then `document_sha256` = that file's SHA-256.
2. Otherwise, take the distinct sources as lines `<kind>:<sha256>`. Sort them by code-unit order, then:

   `document_sha256 = SHA-256( UTF-8( "stocklens-news-sources/v1\n" + lines.join("\n") + "\n" ) )`

A withdrawal has `document_sha256 = null` (Phase 1).

Test vectors (in `test/core.test.mjs`):

| Sources | document_sha256 |
|---|---|
| docx `aaaa…a` (64 × "a") | `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa` |
| docx `aaaa…a` + text `bbbb…b` (in any order) | `dcb30f6ba22163aacd41f440f7ee5de103440f79a5d1b07118d4873885659d32` |
| csv `aaaa…a` alone | `9371e35c45cd71f6246d75839856c8b398e1c2cbf260e92c5a64246f4afe982b` |
| text hash of `"Alpha\r\nBeta"` | `c4457665fd3e62b0c9fc21865ea17bb837f9b86b2c2fa353f693eda8c9e97760` (= SHA-256 of `"Alpha\nBeta"`) |

## Sequence numbers

`next = max(last_sequence + 1, current key's last_sequence + 1, now in ms)`. This is the same rule as the web News Admin.

- It persists across key rotation and migration: a migrated web key keeps its `last_sequence`.
- A signing whose file cannot be written is rolled back, so no sequence is consumed.
- Positions in an edition run 1..n, in category order (the six, as listed above), then in import order.

## Vault format

The vault uses the same cryptography as the web News Admin:
- PBKDF2-SHA-256, 600,000 rounds, turns the password into a key that wraps a random AES-256-GCM data key.
- The data key encrypts gzip(JSON state), with the header as AAD.
- Format: `stocklens-news-admin-desktop`.
- The data-key AAD is identical to the web vault's, so migrating keeps the same password-wrapped data key, and the existing signing-key record works unchanged.
- The signing key is ECDSA P-256. It is wrapped with the data key (WebCrypto `wrapKey`, AES-GCM, AAD bound to key id and public key) and unwrapped only as a non-extractable, sign-only key.
