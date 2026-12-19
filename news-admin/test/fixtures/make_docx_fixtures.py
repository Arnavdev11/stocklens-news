#!/usr/bin/env python3
"""Generates the DOCX test fixtures with python-docx (pip install python-docx==1.2.0), using Word's own default template and
built-in styles. All text is synthetic. Run from anywhere:  python3 news-admin/test/fixtures/make_docx_fixtures.py
The generated files are committed; news-admin/test/docx-styles.test.mjs checks the parser against them."""
import copy, os
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "docx")
os.makedirs(OUT, exist_ok=True)
DASH = "\u2013"

def num_pr(paragraph_or_style_ppr, num_id, ilvl=None):
    ppr = paragraph_or_style_ppr
    np = OxmlElement("w:numPr")
    if ilvl is not None:
        il = OxmlElement("w:ilvl"); il.set(qn("w:val"), str(ilvl)); np.append(il)
    if num_id is not None:
        ni = OxmlElement("w:numId"); ni.set(qn("w:val"), str(num_id)); np.append(ni)
    ppr.append(np)

def list_number_num_id(doc):
    st = doc.styles["List Number"]
    return st.element.pPr.numPr.numId.val

def save(doc, name):
    doc.save(os.path.join(OUT, name)); print("wrote", name)

# A. Built-in "Heading 1" headings, items in Word's built-in "List Number" style (numbering inherited from the style)
d = Document()
d.add_paragraph("Corporate Announcements " + DASH + " 18 December 2026", style="Title")
d.add_paragraph("Short, category-wise summary | Duplicate announcements consolidated")
for heading, items in [
    ("Order Wins / New Projects", ["Alpha Rail " + DASH + " Wins \u20b91,250 Cr order for 40 locomotives.", "Beta Power " + DASH + " Bags 300 MW solar EPC contract."]),
    ("Acquisition / Strategic Investment", ["Gamma Foods " + DASH + " To acquire 51% stake in Delta Dairy."]),
    ("Merger / Demerger / JV", ["Epsilon Infra " + DASH + " Board approves demerger of EPC business."]),
    ("Fundraising / OFS / Preferential Issue / Buyback", ["Zeta Bank " + DASH + " Approves \u20b9700 Cr preferential issue."]),
    ("Management / Board Changes", ["\u0909\u0926\u093e\u0939\u0930\u0923 \u0932\u093f\u092e\u093f\u091f\u0947\u0921 " + DASH + " \u0928\u090f CEO \u0928\u093f\u092f\u0941\u0915\u094d\u0924\u0964"]),
    ("Credit Rating", ["Eta Networks " + DASH + " ICRA reaffirms A (Positive)."]),
    ("Expansion / Capex", ["Theta Cement " + DASH + " Commissions 2 MTPA grinding unit."]),
    ("Other News", ["Iota Pharma " + DASH + " Receives USFDA EIR for Unit 2."]),
]:
    d.add_heading(heading, level=1)
    for it in items: d.add_paragraph(it, style="List Number")
    if heading.startswith("Order Wins"):
        d.add_paragraph("Note: figures are as reported by the companies; this sentence is explanatory text.")
    if heading.startswith("Fundraising"):
        d.add_paragraph("Kappa Finance " + DASH + " Raises \u20b9150 Cr via NCDs.", style="List Bullet")
save(d, "list-number-style.docx")

# B. Typed, bold, numbered headings in Normal style (like the owner's daily document); items in "List Number";
#    plus: an unknown heading with items, a typed-number item, a custom style based on "List Number",
#    a "List Number" paragraph with numbering switched off (numId 0), and a sub-level entry
d = Document()
d.add_paragraph("Corporate Announcements " + DASH + " 18 December 2026")
news_item = d.styles.add_style("News Item", WD_STYLE_TYPE.PARAGRAPH)
news_item.base_style = d.styles["List Number"]
def bold_heading(t):
    p = d.add_paragraph(); r = p.add_run(t); r.bold = True
bold_heading("1. Order Wins / New Projects")
d.add_paragraph("Alpha Rail " + DASH + " Wins order (List Number).", style="List Number")
d.add_paragraph("Beta Power " + DASH + " Bags contract (custom style based on List Number).", style="News Item")
sub = d.add_paragraph("Detail line under Beta Power (sub-level).", style="List Number"); num_pr(sub._p.get_or_add_pPr(), None, ilvl=1)
off = d.add_paragraph("Numbering switched off on this List Number paragraph.", style="List Number"); num_pr(off._p.get_or_add_pPr(), 0)
bold_heading("2. Credit Rating")
d.add_paragraph("Eta Networks " + DASH + " ICRA reaffirms A (Positive).", style="List Number")
d.add_paragraph("1. Manual Ltd " + DASH + " Typed number, not Word numbering.")
bold_heading("3. Dividends")
d.add_paragraph("Lambda Ltd " + DASH + " Declares interim dividend.", style="List Number")
bold_heading("4. Expansion / Capex")
d.add_paragraph("Theta Cement " + DASH + " New plant.", style="List Number")
save(d, "typed-headings-list-number.docx")

# C. Headings that are themselves NUMBERED by Word ("Heading 1" style given list numbering), items in "List Number"
d = Document()
d.add_paragraph("Corporate Announcements " + DASH + " 18 December 2026", style="Title")
h1 = d.styles["Heading 1"]
num_pr(h1.element.get_or_add_pPr(), list_number_num_id(d))
d.add_heading("Order Wins", level=1)
d.add_paragraph("Alpha Rail " + DASH + " Wins order.", style="List Number")
d.add_heading("Dividends", level=1)
d.add_paragraph("Lambda Ltd " + DASH + " Declares dividend.", style="List Number")
d.add_heading("Credit Ratings", level=1)
d.add_paragraph("Eta Networks " + DASH + " Upgraded.", style="List Number")
save(d, "numbered-headings.docx")

# D. Numbering applied DIRECTLY to Normal paragraphs (w:numPr in the paragraph; how the owner's sample is built)
d = Document()
d.add_paragraph("Corporate Announcements " + DASH + " 18 December 2026")
nid = list_number_num_id(d)
for heading, items in [("1. Order Wins / New Projects", ["Alpha Rail " + DASH + " Wins order."]), ("2. Fundraising", ["Zeta Bank " + DASH + " QIP of \u20b9500 Cr."])]:
    d.add_paragraph(heading)
    for it in items:
        p = d.add_paragraph(it); num_pr(p._p.get_or_add_pPr(), nid, ilvl=0)
save(d, "direct-numbering.docx")
