"""Builds docs/ExpiryGuard_Cloud_Deploy.pdf  (py docs/make_deploy_pdf.py; needs reportlab)."""
import os

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer,
                                Table, TableStyle)

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "ExpiryGuard_Cloud_Deploy.pdf")

F = r"C:\Windows\Fonts"
pdfmetrics.registerFont(TTFont("Cal", os.path.join(F, "calibri.ttf")))
pdfmetrics.registerFont(TTFont("CalB", os.path.join(F, "calibrib.ttf")))
pdfmetrics.registerFont(TTFont("CalI", os.path.join(F, "calibrii.ttf")))
pdfmetrics.registerFontFamily("Cal", normal="Cal", bold="CalB", italic="CalI", boldItalic="CalB")
pdfmetrics.registerFont(TTFont("Mono", os.path.join(F, "consola.ttf")))

GREEN = colors.HexColor("#15803d")
DARK = colors.HexColor("#111827")
GREY = colors.HexColor("#4b5563")
LIGHT = colors.HexColor("#f0fdf4")
LINE = colors.HexColor("#d1d5db")
AMBER = colors.HexColor("#b45309")
CODE_BG = colors.HexColor("#f3f4f6")

title = ParagraphStyle("t", fontName="CalB", fontSize=24, leading=28, textColor=DARK, alignment=TA_CENTER)
subtitle = ParagraphStyle("st", fontName="Cal", fontSize=12, leading=16, textColor=GREY, alignment=TA_CENTER)
h1 = ParagraphStyle("h1", fontName="CalB", fontSize=15, leading=20, textColor=GREEN, spaceBefore=12, spaceAfter=6)
h2 = ParagraphStyle("h2", fontName="CalB", fontSize=12, leading=16, textColor=DARK, spaceBefore=8, spaceAfter=4)
body = ParagraphStyle("b", fontName="Cal", fontSize=10.5, leading=14.5, textColor=DARK, spaceAfter=5)
small = ParagraphStyle("s", fontName="Cal", fontSize=9.5, leading=12.5, textColor=DARK)
smallb = ParagraphStyle("sb", parent=small, fontName="CalB")
head = ParagraphStyle("hd", parent=small, fontName="CalB", textColor=colors.white)
bullet = ParagraphStyle("bl", parent=body, leftIndent=12, bulletIndent=2, spaceAfter=2)
code = ParagraphStyle("c", fontName="Mono", fontSize=9, leading=12, textColor=DARK, leftIndent=6,
                      backColor=CODE_BG, borderPadding=6, spaceBefore=4, spaceAfter=6)
callout = ParagraphStyle("cl", parent=body, textColor=AMBER, backColor=LIGHT, borderColor=AMBER,
                         borderWidth=0.5, borderPadding=8, leftIndent=0, rightIndent=0,
                         spaceBefore=6, spaceAfter=6)


def tbl(rows, widths, header=True, header_cells=None):
    data = []
    if header and header_cells:
        data.append([Paragraph(c, head) for c in header_cells])
    for r in rows:
        data.append([Paragraph(c, small) for c in r])
    t = Table(data, colWidths=widths, repeatRows=1 if header else 0)
    style = [("BOX", (0, 0), (-1, -1), 0.5, LINE),
             ("INNERGRID", (0, 0), (-1, -1), 0.3, LINE),
             ("VALIGN", (0, 0), (-1, -1), "TOP"),
             ("LEFTPADDING", (0, 0), (-1, -1), 5),
             ("RIGHTPADDING", (0, 0), (-1, -1), 5),
             ("TOPPADDING", (0, 0), (-1, -1), 5),
             ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]
    if header and header_cells:
        style.append(("BACKGROUND", (0, 0), (-1, 0), GREEN))
    t.setStyle(TableStyle(style))
    return t


def bullets(items, style=bullet):
    return [Paragraph(f"\u2022 &nbsp;{t}", style) for t in items]


story = []

# --- Cover ---
story.append(Spacer(1, 30 * mm))
story.append(Paragraph("ExpiryGuard \u2014 Cloud Deployment", title))
story.append(Spacer(1, 3 * mm))
story.append(Paragraph("Supabase (PostgreSQL) + Render, free tier, no card required", subtitle))
story.append(Spacer(1, 2 * mm))
story.append(Paragraph("Design brief, changelog and live-deploy record of the PostgreSQL port", subtitle))
story.append(Spacer(1, 2 * mm))
story.append(Paragraph("Live at <b>https://expiryguard-m1jq.onrender.com</b>", subtitle))
story.append(Spacer(1, 60 * mm))
story.append(Paragraph(
    "This document records the work done in this session: why we picked Supabase + Render, how the "
    "codebase was changed to let the existing T-SQL queries run against PostgreSQL unchanged, which "
    "files were added or edited, and what was fixed after the first live deploy. The service is now "
    "running on Render, backed by a Supabase PostgreSQL 17 database in eu-west-1, and has been "
    "exercised through first-time store setup.",
    body))
story.append(PageBreak())

# --- 1. Context ---
story.append(Paragraph("1. Context and goals", h1))
story.append(Paragraph(
    "ExpiryGuard was built as a Node.js server talking to a local Microsoft SQL Server instance "
    "through <b>msnodesqlv8</b> with Windows Authentication. The owner wanted to run it online so "
    "every employee signs in and sees the same live data, without touching the laptop setup. Two "
    "hard constraints came up:",
    body))
story += bullets([
    "<b>No card available</b>: Azure, AWS, GCP, Railway and Fly all require a card for identity, even on their free tiers.",
    "<b>Local SSMS must keep working</b>: the project still runs on the developer's laptop with the Windows-Auth driver.",
])
story.append(Paragraph(
    "The path chosen is <b>Supabase</b> (free PostgreSQL 17, 500&nbsp;MB, card-free sign-up) for the "
    "cloud database and <b>Render.com</b> (free Node web service, card-free) for the host. The "
    "schema and every query stay written in T-SQL for the laptop; a translator inside the Postgres "
    "driver rewrites the text at runtime, so no service code changes between the two environments. "
    "The live project is Supabase <font face='Mono'>kcqendxtrymxbznfznse</font> in region "
    "<font face='Mono'>eu-west-1</font>, reached by the Render service through the transaction "
    "pooler at <font face='Mono'>aws-0-eu-west-1.pooler.supabase.com:6543</font>.",
    body))
story.append(Paragraph(
    "<b>ISP note.</b> From the developer's home network, outbound TCP to ports 5432 and 6543 is "
    "blocked. That means direct connections to Supabase time out on the laptop, but they work "
    "from Render's datacenter, which is where the service actually talks to Supabase. The laptop "
    "still runs the full test suite against pglite, with no network required.",
    body))

# --- 2. Architecture ---
story.append(Paragraph("2. Architecture after the port", h1))
story.append(Paragraph(
    "The database layer is now a dispatcher with three paths. The services keep calling "
    "<font face='Mono'>createDb(options).query(sql, params)</font> with <font face='Mono'>?</font> "
    "placeholders either way.",
    body))
story.append(Spacer(1, 2 * mm))
story.append(tbl([
    ["Local laptop (SSMS)", "<font face='Mono'>SQLSERVER_HOST=localhost</font>",
     "<font face='Mono'>msnodesqlv8</font> \u2014 Windows Auth, ODBC"],
    ["Cloud, SQL Server (Azure SQL)", "<font face='Mono'>SQLSERVER_HOST + SQLSERVER_USER + SQLSERVER_PASSWORD</font>",
     "<font face='Mono'>mssql</font> \u2014 cross-platform, encrypted TDS"],
    ["Cloud, PostgreSQL (Supabase, Neon)", "<font face='Mono'>DATABASE_URL=postgres://\u2026</font>",
     "<font face='Mono'>pg</font> \u2014 with T-SQL \u2192 Postgres translator"],
], [50 * mm, 65 * mm, 55 * mm], header_cells=["Environment", "Required env var(s)", "Driver chosen"]))
story.append(Spacer(1, 4 * mm))
story.append(Paragraph(
    "On a cold start, the server binds to <font face='Mono'>0.0.0.0</font> when a cloud env is "
    "detected, runs the first-time migration against the configured database, and starts the hourly "
    "expiry check. Every statement is still a parameterised query \u2014 the translator rewrites the "
    "SQL text but never interpolates values.",
    body))

# --- 3. New and changed files ---
story.append(Paragraph("3. Files added or changed", h1))

files_added = [
    ("<font face='Mono'>database/migrations-pg/001_platform.sql</font>",
     "PostgreSQL schema mirroring the SQL Server migration. 22 tables, two append-only triggers "
     "(for StockMovements and AuditLog), the BatchesOn table-valued function and the CurrentStock "
     "view. Identifiers are kept PascalCase and quoted so the translated runtime queries find them."),
    ("<font face='Mono'>server/db-pg.js</font>",
     "The PostgreSQL adapter and the T-SQL \u2192 Postgres translator. Same public shape as "
     "db.js / db-cloud.js (<font face='Mono'>prepare</font>, <font face='Mono'>raw</font>, "
     "<font face='Mono'>query</font>, <font face='Mono'>transaction</font>, <font face='Mono'>close</font>). "
     "Supports both <font face='Mono'>pg</font> (production) and <font face='Mono'>pglite</font> "
     "(in-process, used by the smoke test)."),
    ("<font face='Mono'>server/db-errors.js</font>",
     "Shared <font face='Mono'>AppError</font> class, pulled out of db.js so db-pg.js and db-cloud.js "
     "can import it without a circular dependency. db.js re-exports it so the services need no change."),
    ("<font face='Mono'>server/db-cloud.js</font>",
     "Earlier Azure SQL adapter (mssql driver). Kept in place for anyone who still has a SQL Server "
     "subscription; it is not used by the Supabase path."),
    ("<font face='Mono'>scripts/test-db-pg.mjs</font>",
     "Smoke test: 13 translator unit tests plus 13 live queries running against pglite \u2014 26 in "
     "total. Covers the migration, an end-to-end create (store, user, product, batch), the BatchesOn "
     "function, the append-only trigger, a multi-statement DELETE, a report query, the supplier list "
     "with STRING_AGG, <font face='Mono'>sp_getapplock</font> translated to "
     "<font face='Mono'>pg_advisory_xact_lock</font>, <font face='Mono'>OPENJSON</font> "
     "translated to <font face='Mono'>jsonb_array_elements_text</font>, and the full "
     "<i>setup</i> flow (lockStore + inserts + audit)."),
    ("<font face='Mono'>scripts/test-supabase.mjs</font>",
     "One-off sanity check that connects to the real Supabase pooler with the DATABASE_URL in "
     "<font face='Mono'>.env.local</font>. Times out on the developer's laptop because the ISP "
     "blocks the pooler ports; passes from Render."),
    ("<font face='Mono'>render.yaml</font>",
     "Render blueprint. One web service, free plan, Node 20, build + start commands; one secret "
     "env var <font face='Mono'>DATABASE_URL</font>. Blueprint is picked up by Render's \u201cNew Blueprint\u201d flow."),
    ("<font face='Mono'>docs/DEPLOY.md</font>",
     "Step-by-step: creating the Supabase project, finding the pooled connection string, deploying "
     "to Render, setting up the first store, day-to-day operations, troubleshooting."),
]

files_edited = [
    ("<font face='Mono'>server/db.js</font>",
     "Thin dispatcher. If <font face='Mono'>options.connectionString</font> is present \u2192 Postgres. "
     "Else if <font face='Mono'>options.user</font> is set \u2192 Azure SQL. Else \u2192 the existing "
     "msnodesqlv8 code path, unchanged. <font face='Mono'>AppError</font> moved to db-errors.js and "
     "re-exported here, so the services keep importing it from db.js."),
    ("<font face='Mono'>server/platform.js</font>",
     "Detects <font face='Mono'>DATABASE_URL</font> and passes it through as a "
     "<font face='Mono'>connectionString</font>. On cloud (either Postgres or "
     "<font face='Mono'>SQLSERVER_USER</font>) the LAN gate is forced on so the API stops refusing "
     "non-local clients. On Postgres the demo database is opt-in via "
     "<font face='Mono'>DEMO_DATABASE_URL</font> (Supabase gives one DB per project)."),
    ("<font face='Mono'>server/api.js</font>",
     "The setup endpoint check now lets non-local clients through when the LAN gate is on, so "
     "first-time store setup works from a browser hitting the public Render URL."),
    ("<font face='Mono'>server/index.js</font>",
     "Startup check now accepts either <font face='Mono'>DATABASE_URL</font> or "
     "<font face='Mono'>SQLSERVER_HOST</font>. In cloud mode (either Postgres or Azure SQL) the "
     "HTTP server binds to <font face='Mono'>0.0.0.0</font> instead of 127.0.0.1."),
    ("<font face='Mono'>README.md, docs/PLATFORM.md, docs/viva/guide.html, "
     "src/main.jsx, src/platform/api.js, src/services/storageService.js</font>",
     "Vercel mentions removed and replaced with Render + Supabase. The live URL "
     "<font face='Mono'>https://expiryguard-m1jq.onrender.com</font> is quoted everywhere, and the "
     "viva Q&amp;A now describes the translator architecture."),
    ("<font face='Mono'>.env.example</font>",
     "Cloud sections (Supabase and Azure SQL) added below the local one. The file still works as "
     "the laptop's starter .env.local."),
    ("<font face='Mono'>package.json</font>",
     "Added <font face='Mono'>pg@^8.13.0</font> (prod) and <font face='Mono'>@electric-sql/pglite@^0.2.14</font> "
     "(dev). Added <font face='Mono'>test:pg</font> script."),
]

story.append(Paragraph("New files", h2))
for name, desc in files_added:
    story.append(Paragraph(f"\u2022 &nbsp;{name} \u2014 {desc}", bullet))

story.append(Paragraph("Edited files", h2))
for name, desc in files_edited:
    story.append(Paragraph(f"\u2022 &nbsp;{name} \u2014 {desc}", bullet))

story.append(PageBreak())

# --- 4. Translator spec ---
story.append(Paragraph("4. The T-SQL \u2192 PostgreSQL translator", h1))
story.append(Paragraph(
    "The translator lives in <font face='Mono'>server/db-pg.js</font>. Every query goes through "
    "<font face='Mono'>translate(sql)</font> before <font face='Mono'>bindParams()</font> rewrites "
    "the <font face='Mono'>?</font> placeholders to <font face='Mono'>$1, $2, \u2026</font>. Order "
    "matters: the string-literal-aware passes come first so later regex-based rules never match "
    "inside quoted text.",
    body))

rules = [
    ("Unicode literal", "<font face='Mono'>N'hello'</font>", "<font face='Mono'>'hello'</font>"),
    ("Current time",   "<font face='Mono'>SYSDATETIME()</font> / <font face='Mono'>GETDATE()</font>",
                       "<font face='Mono'>CURRENT_TIMESTAMP</font>"),
    ("Null-coalesce",  "<font face='Mono'>ISNULL(a, b)</font>", "<font face='Mono'>COALESCE(a, b)</font>"),
    ("Row limit",      "<font face='Mono'>SELECT TOP 10 \u2026</font>", "<font face='Mono'>SELECT \u2026 LIMIT 10</font>"),
    ("Date arithmetic","<font face='Mono'>DATEDIFF(DAY, a, b)</font>", "<font face='Mono'>((b)::date - (a)::date)</font>"),
    ("Date arithmetic","<font face='Mono'>DATEADD(MINUTE, n, x)</font>",
                       "<font face='Mono'>((x) + (n) * INTERVAL '1 minute')</font>"),
    ("ISO conversion", "<font face='Mono'>CONVERT(char(10), x, 23)</font>",
                       "<font face='Mono'>TO_CHAR(x, 'YYYY-MM-DD')</font>"),
    ("Casts",          "<font face='Mono'>CAST(x AS NVARCHAR(MAX))</font>", "<font face='Mono'>(x)::text</font>"),
    ("Casts",          "<font face='Mono'>CAST(x AS DATETIME2)</font>", "<font face='Mono'>(x)::timestamp</font>"),
    ("String aggregate", "<font face='Mono'>STRING_AGG(e, s) WITHIN GROUP (ORDER BY c)</font>",
                       "<font face='Mono'>STRING_AGG(e, s ORDER BY c)</font>"),
    ("Lateral joins",  "<font face='Mono'>CROSS APPLY (\u2026) q</font>",
                       "<font face='Mono'>CROSS JOIN LATERAL (\u2026) q</font>"),
    ("Lateral joins",  "<font face='Mono'>OUTER APPLY (\u2026) q</font>",
                       "<font face='Mono'>LEFT JOIN LATERAL (\u2026) q ON TRUE</font>"),
    ("Insert returning",
                       "<font face='Mono'>INSERT \u2026 OUTPUT inserted.X VALUES (\u2026)</font>",
                       "<font face='Mono'>INSERT \u2026 VALUES (\u2026) RETURNING X</font>"),
    ("Update returning",
                       "<font face='Mono'>UPDATE \u2026 OUTPUT inserted.X WHERE \u2026</font>",
                       "<font face='Mono'>UPDATE \u2026 WHERE \u2026 RETURNING X</font>"),
    ("Identifiers",    "<font face='Mono'>store.Stores.StoreId</font>",
                       "<font face='Mono'>store.\"Stores\".\"StoreId\"</font> (case kept)"),
    ("Identifiers",    "<font face='Mono'>[Percent]</font>", "<font face='Mono'>\"Percent\"</font>"),
    ("Advisory lock",  "<font face='Mono'>EXEC sp_getapplock @Resource=?, \u2026</font>",
                       "<font face='Mono'>WITH _lock AS (SELECT pg_advisory_xact_lock(hashtextextended((?)::text,0))) SELECT 0 AS \"Result\" FROM _lock</font>"),
    ("JSON array unpack",
                       "<font face='Mono'>OPENJSON(CAST(? AS NVARCHAR(MAX)))</font>",
                       "<font face='Mono'>jsonb_array_elements_text((?)::jsonb) AS \"value\"</font>"),
]
story.append(Spacer(1, 2 * mm))
story.append(tbl(rules, [36 * mm, 70 * mm, 64 * mm],
                 header_cells=["Rule", "T-SQL input", "PostgreSQL output"]))
story.append(Spacer(1, 4 * mm))
story.append(Paragraph(
    "Multi-statement text (e.g. the engine's twice-daily cleanup: "
    "<font face='Mono'>DELETE \u2026; DELETE \u2026</font>) bypasses pg's extended query protocol: "
    "when no parameters are bound, the driver sends it as a simple query, which permits several "
    "statements in one call. Pglite uses the equivalent <font face='Mono'>exec()</font> API.",
    body))

# --- 5. Validation ---
story.append(Paragraph("5. How the port was validated", h1))
story.append(Paragraph(
    "There were two independent test runs. Both pass on the branch as it was pushed.",
    body))
story.append(Paragraph("Local SSMS \u2014 <font face='Mono'>npm run test:platform</font>", h2))
story += bullets([
    "130 platform tests across accounts, catalog, stock movements, batches, discounts, sales, supplier returns, reports and migrations.",
    "Runs against the SQL Server on the developer's laptop, through the unchanged msnodesqlv8 path.",
    "Proves the dispatch change did not regress anything in the local setup.",
])
story.append(Paragraph("Postgres port \u2014 <font face='Mono'>npm run test:pg</font>", h2))
story += bullets([
    "13 translator unit tests covering every rule in the table above.",
    "13 live queries against an in-process Postgres (pglite): migration, end-to-end create (store \u2192 user \u2192 product \u2192 batch), BatchesOn TVF, CROSS APPLY in services, append-only trigger refusing UPDATE, multi-statement DELETE, a report with TOP + CONVERT + DATEADD, the supplier list with OUTER APPLY + STRING_AGG + CONVERT, sp_getapplock, OPENJSON over a batch payload, full setup flow (lockStore + inserts + audit), commit-then-rollback transaction.",
    "Total <b>26/26</b>. Runs in-process; no network, no system install. Pglite ships as a dev dependency only.",
])
story.append(Paragraph("Live Supabase + Render \u2014 verified", h2))
story += bullets([
    "Render service <font face='Mono'>srv-dcqbkaflk1mc73ao4b00</font> deploys automatically on every push to <font face='Mono'>main</font>.",
    "First deploy reached <i>live</i> in ~2 minutes; the migration ran against Supabase and <font face='Mono'>/api/session</font> returned <font face='Mono'>{platform:true, needsSetup:true}</font>.",
    "Two follow-up deploys (LAN gate fix and sp_getapplock translator rule) also reached <i>live</i>. After the user's first-store setup, <font face='Mono'>/api/session</font> returns <font face='Mono'>needsSetup:false</font>.",
])
story.append(callout_box := Paragraph(
    "<b>Live URL:</b> <font face='Mono'>https://expiryguard-m1jq.onrender.com</font>. Data is "
    "visible in Supabase Studio under the <font face='Mono'>store</font> schema (not the default "
    "<font face='Mono'>public</font> schema).",
    callout))

# --- 6. Deployment recap ---
story.append(PageBreak())
story.append(Paragraph("6. Deployment recap (what the user still clicks)", h1))
story.append(Paragraph(
    "The full step-by-step is in <font face='Mono'>docs/DEPLOY.md</font>. The short version:",
    body))
story.append(Paragraph("Supabase (~5 min)", h2))
story += bullets([
    "Open <font face='Mono'>supabase.com</font>, sign up with GitHub or e-mail \u2014 no card.",
    "Create a project named <font face='Mono'>expiryguard</font>; keep the DB password.",
    "<b>Settings \u2192 Database \u2192 Connection string \u2192 Transaction pooler</b>: copy the URI, paste in the DB password. That URL is the Render secret.",
])
story.append(Paragraph("Render (~5 min)", h2))
story += bullets([
    "<font face='Mono'>git push</font> the current branch.",
    "<font face='Mono'>render.com</font> \u2192 sign in with GitHub \u2192 <b>New + \u2192 Blueprint</b> \u2192 pick the repo.",
    "Render reads <font face='Mono'>render.yaml</font> and prompts for <font face='Mono'>DATABASE_URL</font>. Paste. Apply.",
    "First build is ~5 min. When done, open the Render URL.",
])
story.append(Paragraph("Live (~2 min)", h2))
story += bullets([
    "First request triggers the migration on Supabase; the sign-in page then loads.",
    "<b>Set up this store</b>, create the Management user, sign in.",
    "Add employees from <b>Users</b>. Each sees the same data from any device.",
])

# --- 6b. Fixes after first live deploy ---
story.append(Paragraph("6b. Fixes after the first live deploy", h1))
story.append(Paragraph(
    "The service reached <i>live</i> on the first push. The next two issues were caught against the "
    "real Supabase database and fixed in the three commits that follow:",
    body))
story.append(tbl([
    ["<font face='Mono'>95b0764</font>",
     "Port the server to PostgreSQL so it can deploy to Supabase + Render for free \u2014 first live deploy."],
    ["<font face='Mono'>a7aaf3b</font>",
     "Open the API on cloud deploys (DATABASE_URL or SQLSERVER_USER). Fixes the 403 \u2018ExpiryGuard is open to this computer only\u2019 that the LAN gate was returning from Render."],
    ["<font face='Mono'>4f07177</font>",
     "Translate <font face='Mono'>sp_getapplock</font> and <font face='Mono'>OPENJSON</font> so setup and legacy-migration work on Postgres. Fixes the \u2018Something went wrong on the server\u2019 banner on first-time store setup."],
    ["<font face='Mono'>01efd42</font>",
     "Update the docs for the Render + Supabase deploy, remove Vercel mentions."],
], [36 * mm, 134 * mm], header_cells=["Commit", "What it changed"]))
story.append(Spacer(1, 3 * mm))
story.append(Paragraph(
    "Both runtime fixes are covered by new tests in <font face='Mono'>scripts/test-db-pg.mjs</font> "
    "(the OPENJSON case flushed out an ordering bug in the translator: the CAST-to-text rule was "
    "running first and stealing the pattern). After reordering, 26/26 pass.",
    body))

# --- 7. Trade-offs ---
story.append(Paragraph("7. Known trade-offs and follow-ups", h1))
story += bullets([
    "<b>Render free plan sleeps</b> after 15 min of inactivity. First request after sleep takes ~30 s. Upgrade to $7/mo for always-on.",
    "<b>Supabase free pauses</b> projects after 7 days of no queries. Open the dashboard once to resume.",
    "<b>Translator is regex-based</b>, not a parser. It covers every pattern used by the current services (including sp_getapplock and OPENJSON, added after the first live deploy) and is exercised by test:pg, but any new T-SQL feature a future service query uses means adding a rule.",
    "<b>Demo store</b> is only available on the laptop setup. Supabase free has one database per project; pointing <font face='Mono'>DEMO_DATABASE_URL</font> at a second Supabase project would enable it in the cloud.",
    "<b>No card-free SQL Server option exists today.</b> If one appears, the Azure SQL path in db-cloud.js is already in place.",
])

# --- 8. Dependency summary ---
story.append(Paragraph("8. Dependency changes", h1))
story.append(tbl([
    ["<font face='Mono'>pg</font>", "^8.13.0", "dependency", "PostgreSQL client used on Render."],
    ["<font face='Mono'>@electric-sql/pglite</font>", "^0.2.14", "devDependency",
     "In-process Postgres for the translator smoke test; not shipped to production."],
    ["<font face='Mono'>mssql</font>", "^11.0.3", "dependency",
     "Cross-platform SQL Server client used by the Azure SQL path (added in an earlier commit; kept)."],
    ["<font face='Mono'>msnodesqlv8</font>", "^6.3.1", "optionalDependency",
     "Windows-only ODBC driver for the local laptop path. Render skips it on Linux."],
], [48 * mm, 22 * mm, 34 * mm, 66 * mm],
                 header_cells=["Package", "Version", "Section", "Purpose"]))

doc = SimpleDocTemplate(OUT, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm,
                        topMargin=18 * mm, bottomMargin=18 * mm,
                        title="ExpiryGuard \u2014 Cloud Deployment")
doc.build(story)
print(f"wrote {OUT}")
