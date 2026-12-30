# Deploying ExpiryGuard to the cloud

This guide takes ExpiryGuard from running on your laptop to running on the public web, free, in
about 20 minutes. **No card needed** on either service.

- **Database**: Supabase (PostgreSQL, free, 500 MB).
- **Host**: Render.com free web service.
- **Local SSMS keeps working**. You end up with two separate databases: one on your laptop (SQL
  Server, through SSMS) and one in the cloud (Supabase Postgres). They do not share data. The
  server translates its T-SQL queries to Postgres on the fly, so no code changes between the two.

---

## 1. Create the cloud database (Supabase)

1. Go to **<https://supabase.com>** → **Start your project** → sign up with **GitHub** or an
   e-mail. No card asked.
2. **New project**:
   - Name: `expiryguard`.
   - Database password: a long one, write it down.
   - Region: nearest to you.
   - Plan: **Free**.
3. Wait ~2 min for the project to provision.
4. In the project, open **Settings → Database → Connection string**.
5. Pick the **Transaction pooler** tab. Copy the URI; it looks like

   ```
   postgres://postgres.<project-ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:5432/postgres
   ```

6. Replace `[YOUR-PASSWORD]` with the password from step 2. This whole string is your
   `DATABASE_URL`.

> Why the Transaction pooler and not the direct connection? Render's free tier hibernates and then
> opens connections in bursts — the pooler handles that gracefully. The direct connection is for
> long-running tools (SSMS/pgAdmin).

---

## 2. Deploy the app (Render.com)

1. Push the current branch to GitHub (`git push`). The repo is
   `https://github.com/Ahmad-Muavia/expiryguard`.
2. Go to **<https://render.com>** → sign in with your GitHub account. No card asked on the free
   tier.
3. **New +** → **Blueprint** → pick the `expiryguard` repository.
4. Render reads [`render.yaml`](../render.yaml) and offers one web service called `expiryguard`.
5. One value is marked *secret* and must be pasted before the build starts:

   | Key            | Value                                                               |
   |----------------|---------------------------------------------------------------------|
   | `DATABASE_URL` | the full connection string from step 1 (with the real password)     |

6. Click **Apply**. The first build takes ~5 min (installs node_modules, runs `vite build`).
7. When the service is live, Render shows a URL like `https://expiryguard.onrender.com`.
   Open it: you land on the sign-in page.

On the first request the server connects to Supabase, creates the `store` schema (tables,
triggers, functions, the `BatchesOn` view), and marks the migration applied. Second request on
is normal.

If something goes wrong, the **Logs** tab in Render shows the error — usually a wrong password or
a typo in the connection string.

---

## 3. Set up the first store and user

Still inside the Render URL:

1. The first page is **Set up your store**.
2. Fill in the store name and the first user (role: Management).
3. You are signed in with that user. Employees create their own account on the first page and choose
   their role. You can also add them under **Employees**. Anybody who has the link can sign up, also as
   Management. Every employee has their
   own username and password and signs in from any device.

The data they enter and the stock they move are kept in the Supabase database. Anyone who signs
in — on a phone, tablet, laptop — sees the same, up-to-date numbers.

---

## 4. Day-to-day

- **Local work** keeps running against SSMS (`npm run dev` / `npm start`). Your `.env.local` has
  only the local keys, so `DATABASE_URL` is not set and the server picks the Windows-Auth driver.
  Your laptop and the cloud are two separate databases.
- **Deploy a change**: commit to `main` and push. Render rebuilds automatically.
- **Browse the cloud data**: in the Supabase dashboard open **Table editor** or run SQL in
  **SQL editor**. You can read every table and view — same as SSMS, different UI.
- **Rotating the password**: change it in Supabase → **Settings → Database** → **Reset database
  password**. Update `DATABASE_URL` in Render's **Environment** → **Save, rebuild and deploy**.
- **Free limits**: Supabase free pauses projects after 7 days of no activity and resumes on the
  next query. Render's free service sleeps after 15 min of inactivity; the first request after a
  sleep takes ~30 s. Both are fine for a demo; for always-on, pay $7/mo on either side.

---

## 5. Switching back and forth (dev vs. prod)

| Where you run                   | Env you set              | Driver used          |
|---------------------------------|--------------------------|----------------------|
| `npm start` on laptop with SSMS | `SQLSERVER_HOST=localhost` (default) | msnodesqlv8 (Windows Auth) |
| Render + Supabase               | `DATABASE_URL=postgres://…`          | pg                   |
| Render + Azure SQL              | `SQLSERVER_HOST=…` + `SQLSERVER_USER` + `SQLSERVER_PASSWORD` | mssql |

Each service query is written once in T-SQL; `server/db-pg.js` translates it to Postgres when the
Postgres driver is active.

---

## Troubleshooting

- *"The database cannot be reached"* in the UI → check the Render logs. Most often:
  - Wrong password inside `DATABASE_URL`.
  - Using the "Direct connection" URL on Render free: switch to the **Transaction pooler** URL.
  - Supabase project paused after 7 days of inactivity: open the Supabase dashboard once, then
    retry.
- *The first request is very slow* → Render woke up a sleeping service. The second request is
  normal.
- *A build fails with `msnodesqlv8`* → it's in `optionalDependencies` and Render skips it on
  Linux. If it still runs, re-check `optionalDependencies` in `package.json`.
- *A query returns `column "storeid" does not exist`* → a service query reached pg without going
  through the translator. Open an issue (or run `scripts/test-db-pg.mjs` locally to reproduce).
