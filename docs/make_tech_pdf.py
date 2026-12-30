"""Builds docs/ExpiryGuard_Tech_Stack.pdf  (py -3.14 docs/make_tech_pdf.py; needs reportlab)."""
import os

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table,
                                TableStyle)

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "ExpiryGuard_Tech_Stack.pdf")

F = r"C:\Windows\Fonts"
pdfmetrics.registerFont(TTFont("Cal", os.path.join(F, "calibri.ttf")))
pdfmetrics.registerFont(TTFont("CalB", os.path.join(F, "calibrib.ttf")))
pdfmetrics.registerFont(TTFont("CalI", os.path.join(F, "calibrii.ttf")))
pdfmetrics.registerFontFamily("Cal", normal="Cal", bold="CalB", italic="CalI", boldItalic="CalB")

GREEN = colors.HexColor("#15803d")
DARK = colors.HexColor("#111827")
GREY = colors.HexColor("#6b7280")
LIGHT = colors.HexColor("#f0fdf4")
LINE = colors.HexColor("#d1d5db")

title = ParagraphStyle("t", fontName="CalB", fontSize=26, leading=31, textColor=DARK, alignment=TA_CENTER)
subtitle = ParagraphStyle("st", fontName="Cal", fontSize=13, leading=18, textColor=GREY, alignment=TA_CENTER)
h1 = ParagraphStyle("h1", fontName="CalB", fontSize=16, leading=20, textColor=GREEN, spaceBefore=10, spaceAfter=6)
body = ParagraphStyle("b", fontName="Cal", fontSize=10.5, leading=14.5, textColor=DARK, spaceAfter=5)
small = ParagraphStyle("s", fontName="Cal", fontSize=9.5, leading=12.5, textColor=DARK)
smallb = ParagraphStyle("sb", parent=small, fontName="CalB")
head = ParagraphStyle("hd", parent=small, fontName="CalB", textColor=colors.white)
bullet = ParagraphStyle("bl", parent=body, leftIndent=12, bulletIndent=2, spaceAfter=2)


def table(rows, widths, header=True):
    data = [[Paragraph(c, head) for c in ("Tool / technology", "What it is", "What it does in ExpiryGuard")]] if header else []
    for name, what, role in rows:
        data.append([Paragraph(name, smallb), Paragraph(what, small), Paragraph(role, small)])
    t = Table(data, colWidths=widths, repeatRows=1 if header else 0)
    h = 1 if header else 0
    t.setStyle(TableStyle([
        *([("BACKGROUND", (0, 0), (-1, 0), GREEN)] if header else []),
        ("ROWBACKGROUNDS", (0, h), (-1, -1), [colors.white, LIGHT] if header else [LIGHT, colors.white]),
        ("GRID", (0, 0), (-1, -1), 0.4, LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
    ]))
    return t


W = [38 * mm, 52 * mm, 84 * mm]

SECTIONS = [
    ("1. User interface and app framework",
     "What you see and click in the browser: pages, buttons, forms and the review screen.",
     [
         ("React 18", "A JavaScript library for building user interfaces from components.",
          "Builds every page (Dashboard, Scan Product, My Products, Category Analysis, Expiry Alerts) and component: the live camera view, "
          "the review form with name suggestions, date choices and status, the product table and alerts."),
         ("Vite 8", "A development server and build tool for web apps.",
          "Runs the app on http://localhost:5173 while developing (<i>npm run dev</i>), reloads on code changes, and "
          "packages everything into the <i>dist/</i> folder for a production build (<i>npm run build</i>)."),
         ("JavaScript (ES modules)", "The programming language of the web.",
          "All app logic: date parsing, product-name suggestions, live auto-detect, combining OCR results, image "
          "processing and the neural-network code that runs in the browser."),
         ("HTML and CSS", "Page structure and styling.",
          "Layout, colours, the camera overlay (outlined text lines, green date boxes, status pill), progress bars and "
          "the mobile-friendly design."),
     ]),
    ("2. Camera, images and storage",
     "Browser features, the database, and the online demo.",
     [
         ("MediaDevices / getUserMedia", "The browser API for webcams.",
          "Opens the laptop webcam, lists cameras for the camera switcher, and explains permission problems "
          "(denied, camera busy, no camera)."),
         ("Canvas 2D", "Drawing and pixel access in the browser.",
          "Grabs video frames, converts them to greyscale, measures sharpness (Capture now keeps the sharpest of "
          "several frames), crops, rotates and enhances photos before OCR."),
         ("Web Workers", "Background threads for JavaScript.",
          "Up to four workers find the text and run the neural network in parallel, so the page and video stay smooth "
          "while the camera is scanning."),
         ("SQL Server (SSMS)", "Microsoft's relational database, on this computer.",
          "Main storage when running locally (<i>npm run dev</i> / <i>npm start</i>). Products and stock actions are saved in the "
          "<i>ExpiryGuard</i> database and can be opened in SQL Server Management Studio."),
         ("Local driver msnodesqlv8 (ODBC)", "A Windows-only ODBC driver package for SQL Server.",
          "Lets the Node server connect to the local SQL Server using the Windows login, so no password is stored. "
          "Used by <i>server/db.js</i> when <i>SQLSERVER_HOST=localhost</i>."),
         ("Supabase (PostgreSQL 17)", "A hosted PostgreSQL database with a free plan (500&nbsp;MB).",
          "Holds the online store's data at project <i>kcqendxtrymxbznfznse</i> in region eu-west-1. Every employee signs in "
          "and reads/writes the same database from any device. Browse data in Supabase's Table Editor and SQL Editor "
          "(schema <i>store</i>)."),
         ("pg 8 (node-postgres)", "The cross-platform PostgreSQL client for Node.js.",
          "Used by <i>server/db-pg.js</i> on Render to talk to Supabase. A translator in the same file rewrites every T-SQL query "
          "to PostgreSQL at runtime, so the service code is identical between the two environments."),
         ("Render.com", "A hosting service for Node.js web services with a free plan.",
          "Runs the full server at <b>https://expiryguard-m1jq.onrender.com</b>, auto-redeploys on every push to <i>main</i>. "
          "Config lives in <i>render.yaml</i>; one secret env var (<i>DATABASE_URL</i>) ties it to Supabase."),
         ("pglite (@electric-sql/pglite)", "An in-process PostgreSQL built with WebAssembly.",
          "Dev-only: lets <i>npm run test:pg</i> run the full Postgres migration and the real service queries inside Node, "
          "without a system install. Not shipped to production."),
         ("localStorage", "Small key-value storage inside the browser.",
          "Used by the browser-only build (without a server) and by scanner-only screenshots: the data stays in that browser."),
         ("Notifications API", "Browser pop-up notifications.",
          "Shows expiry reminders (30/15/7/1 days) when you allow notifications."),
     ]),
    ("3. Text recognition (OCR) engines",
     "Two engines read text from the picture; in Auto mode both run and their results are combined.",
     [
         ("DateCodeNet (our own model)", "A small convolutional neural network (about 740,000 parameters, 0.8 MB "
          "with 8-bit weights) trained for this project, using CTC decoding.",
          "Reads date codes, including dot-matrix and inkjet print that normal OCR cannot read, in the formats "
          "used on products in Pakistan. It also reads the product name and other text on the pack."),
         ("ONNX Runtime Web", "Microsoft's open-source engine for running neural networks, compiled to "
          "WebAssembly (with SIMD).",
          "Runs DateCodeNet inside the browser, about 12x faster than plain JavaScript. This speed is what makes "
          "live auto-detect possible. Its files are served locally from <i>public/ort</i>."),
         ("Plain-JavaScript engine (our own, convnet.js)", "A small hand-written neural-network engine "
          "(matrix multiplication, convolutions).",
          "Backup: if ONNX Runtime cannot start, the same model runs here with identical results, just slower. "
          "It is also used in the tests to check the model."),
         ("Tesseract.js 5", "A browser version of the open-source Tesseract OCR engine.",
          "Reads normal printed text: it helps find the product name and supports Auto mode. It uses English "
          "language data stored locally in <i>public/tesseract</i>, so it works offline."),
     ]),
    ("4. Our own image-processing and logic modules",
     "Code written for this project (in src/ml and src/services) that turns pixels into checked product data.",
     [
         ("Text-region finder (textRegions.js)", "Finds every block of text in a whole product photo "
          "(morphological top-hat, thresholding, connected components).",
          "Lets the app read the full picture without manual cropping: each text line is cut out and scaled like a "
          "careful crop, so the small date code and the large product name are both found."),
         ("Line detector (lineDetector.js)", "Finds and straightens text lines inside a region.",
          "Corrects slight rotation, separates closely printed lines (e.g. <i>M ...</i> / <i>E ...</i> on bottles), "
          "handles dark and light print, and prepares 32-pixel-high line images for the model."),
         ("Date-code reader (dateCodeReader.js)", "Glue between the image steps and the model.",
          "Plans the work, sends lines to the model, removes duplicate readings and puts the text in reading order with "
          "positions."),
         ("Zoom reader (zoomRead.js)", "Looks closer at small date codes.",
          "When the first reading gives no certain expiry date, small overlapping windows around the label are enlarged "
          "and read one by one, and vote. Used for photos and for the live camera."),
         ("Date parser (dateParser.js)", "Rules for recognising dates and their labels.",
          "Finds MFG/EXP/Best Before/Packed dates in many formats. It never guesses DD/MM vs MM/DD without "
          "evidence, never invents a day, and flags low-confidence readings."),
         ("Product-name suggestions (productName.js)", "Ranks text lines as possible product names.",
          "Picks the largest text, ignores packaging text (ingredients, price, address), joins two-line names, fixes "
          "look-alike characters, combines both engines and recognises products you saved before."),
         ("Live detector (liveDetector.js)", "Decides when a live reading can be trusted.",
          "Confirms a date when it is read twice in a row, waits briefly for the expiry date, then moves "
          "automatically to the review page."),
         ("Result combiner (combineResults.js)", "Merges the two OCR engines' results.",
          "Takes dates from the stronger result, fills in dates it missed from the other engine, and builds the "
          "name suggestions from both."),
     ]),
    ("5. Training the model (Python, run on the laptop)",
     "No real dataset of Pakistani dot-matrix date codes exists, so training images were generated on the laptop.",
     [
         ("Python 3.14", "Programming language for data science and machine learning.",
          "Runs the training data generator, training, evaluation and export scripts in the <i>training/</i> folder."),
         ("PyTorch 2", "A deep-learning library.",
          "Defines DateCodeNet and trains it on the laptop CPU (about 4.5 hours, 4,000 steps) with the CTC loss, which "
          "learns to read a whole line without character positions."),
         ("OpenCV, NumPy, Pillow", "Image processing, numerical arrays and font rendering.",
          "Generate realistic synthetic labels: dot-matrix printhead simulation, fonts, blur, glare, noise, "
          "curvature, JPEG artefacts, coloured packaging and whole-product test photos."),
         ("scikit-image", "Image-processing algorithms.",
          "Thins font strokes (skeletonisation) so that normal fonts can be turned into dotted print."),
         ("Windows fonts", "Fonts installed on the laptop.",
          "Supply many typefaces for the synthetic text, next to a hand-made 5x7 dot-matrix printer font."),
         ("ONNX, onnxscript, onnxruntime", "Tools for the ONNX model exchange format.",
          "Export the trained PyTorch model for the browser, check that its output matches PyTorch, and store its "
          "weights as 8-bit numbers: a quarter of the size, faster, and as accurate as before."),
     ]),
    ("6. Testing and development tools",
     "How the project was checked to work.",
     [
         ("Node.js and npm", "JavaScript outside the browser, and its package manager.",
          "Installs the libraries (<i>npm install</i>, which also copies the OCR and ONNX files into <i>public/</i>) "
          "and runs the test scripts."),
         ("Test scripts (npm test)", "Automated checks written for the project.",
          "Date-parser tests (Pakistani formats, ambiguity rules), scan-logic tests (names, live detection, "
          "merging), and model tests: both engines must read the same text as PyTorch, and minimum accuracy is required on "
          "held-out test photos and the real bottle photo."),
         ("compare:engines", "Comparison script.",
          "Measures Tesseract vs the trained model vs Auto on dates and product names."),
         ("Playwright + Google Chrome", "Browser automation.",
          "End-to-end tests: a fake webcam showing a product, live auto-detect, upload, review, save, plus the "
          "production build."),
         ("Synthetic and real test images", "Images never used for training.",
          "200 close-ups of date codes, 75 whole-product photos (15 with the real bottle code pasted on), and the "
          "real bottle photo."),
     ]),
]


def footer(c, doc):
    c.saveState()
    c.setFont("Cal", 8.5)
    c.setFillColor(GREY)
    c.drawString(18 * mm, 10 * mm, "ExpiryGuard: technology and tools")
    c.drawRightString(A4[0] - 18 * mm, 10 * mm, f"Page {doc.page}")
    c.restoreState()


story = [
    Spacer(1, 18 * mm),
    Paragraph("ExpiryGuard", title),
    Spacer(1, 4),
    Paragraph("Technology and tools used in the project, and what each one does", subtitle),
    Spacer(1, 12 * mm),
    Paragraph("About the project", h1),
    Paragraph(
        "ExpiryGuard is a local web app that tracks product expiry dates. You show a product to the laptop webcam. "
        "The app finds the date code by itself, reads the product name and the manufacturing, expiry and best-before "
        "dates from the same picture, and opens a review page where you confirm or correct them before saving. "
        "It runs on the laptop, with SQL Server as its database: no API keys and no paid services.",
        body),
    Paragraph("How a scan flows through the tools", h1),
]
steps = [
    "<b>Camera</b>: the browser camera API and canvas capture frames from the webcam.",
    "<b>Find text</b>: our text-region finder and line detector (in Web Workers) locate every text line in the whole picture.",
    "<b>Read text</b>: DateCodeNet reads each line through ONNX Runtime Web; Tesseract.js also reads the picture.",
    "<b>Understand</b>: the date parser finds labelled dates, the name module suggests the product name, and the combiner merges both engines.",
    "<b>Live auto-detect</b>: once two frames agree on a date, the app moves on by itself.",
    "<b>Review and save</b>: React shows the pre-filled form; after you confirm, the product is stored in SQL Server locally, or in Supabase through Render in the cloud.",
]
for i, s in enumerate(steps, 1):
    story.append(Paragraph(s, bullet, bulletText=f"{i}."))
story.append(Spacer(1, 6))

summary = Table([
    [Paragraph("<b>Layer</b>", head), Paragraph("<b>Main tools</b>", head)],
    [Paragraph("Interface", small), Paragraph("React 18, Vite 8, JavaScript, HTML/CSS", small)],
    [Paragraph("Browser features", small), Paragraph("getUserMedia camera, Canvas, Web Workers, Notifications", small)],
    [Paragraph("Local database", small), Paragraph("SQL Server (SSMS) through the ODBC driver msnodesqlv8", small)],
    [Paragraph("Cloud database and hosting", small), Paragraph("Supabase (PostgreSQL 17) through pg; Render.com runs the Node server; pglite for dev tests", small)],
    [Paragraph("Text recognition", small), Paragraph("DateCodeNet (own model) on ONNX Runtime Web; Tesseract.js", small)],
    [Paragraph("Own logic", small), Paragraph("Text-region finder, line detector, date parser, name suggestions, live detector", small)],
    [Paragraph("Model training", small), Paragraph("Python 3.14, PyTorch, OpenCV, NumPy, Pillow, scikit-image, ONNX", small)],
    [Paragraph("Testing", small), Paragraph("Node.js test scripts, Playwright + Chrome, synthetic and real test images", small)],
], colWidths=[40 * mm, 134 * mm])
summary.setStyle(TableStyle([
    ("BACKGROUND", (0, 0), (-1, 0), GREEN),
    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, LIGHT]),
    ("GRID", (0, 0), (-1, -1), 0.4, LINE),
    ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ("TOPPADDING", (0, 0), (-1, -1), 4),
    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
]))
story += [Paragraph("Summary", h1), summary, PageBreak()]

for name, intro, rows in SECTIONS:
    # keep the heading with the first rows of its table
    story.append(KeepTogether([Paragraph(name, h1), Paragraph(intro, body), table(rows[:2], W)]))
    if len(rows) > 2:
        story.append(table(rows[2:], W, header=False))
    story.append(Spacer(1, 8))

story += [
    Paragraph("Why these choices", h1),
    Paragraph("Everything is free, open source or built into the browser, and runs offline on the laptop, as the "
              "project requires (no paid APIs, no login).", bullet, bulletText="•"),
    Paragraph("A custom model was needed because normal OCR (Tesseract) cannot read dot-matrix date codes. On the "
              "test photos it found 12-30% of dates; the trained model found 87-89%.", bullet, bulletText="•"),
    Paragraph("ONNX Runtime Web and Web Workers make the model fast enough to scan live camera frames, so the date "
              "is detected automatically without pressing a button.", bullet, bulletText="•"),
    Paragraph("Every detected value is shown for the user to confirm before saving, so OCR mistakes are not "
              "stored silently.", bullet, bulletText="•"),
]

doc = SimpleDocTemplate(OUT, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm,
                        bottomMargin=18 * mm, title="ExpiryGuard - Technology and Tools", author="ExpiryGuard project")
doc.build(story, onFirstPage=footer, onLaterPages=footer)
print("wrote", OUT)
