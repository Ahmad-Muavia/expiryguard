# Deploying ExpiryGuard to the cloud

This guide takes ExpiryGuard from running on your laptop to running on the public web, free, in
about 20 minutes.

- **Database**: Azure SQL Database free offer (SQL Server compatible, so the schema you already run
  in SSMS runs there unchanged). 100 000 vCore-seconds + 32 GB a month, free forever.
- **Host**: Render.com free web service. The app sleeps after 15 min of no traffic and wakes up on
  the next request (that first request can take ~30 s).
- **Local SSMS keeps working**. Nothing in this guide changes how `npm run dev` or `npm start`
  behave when `.env.local` points at your laptop's SQL Server. You end up with two databases: one
  on your laptop (SSMS) and one in the cloud (Azure SQL). They do not share data.

---

## 1. Create the cloud database (Azure SQL Database, free)

1. Sign in at <https://portal.azure.com> with a Microsoft account. Microsoft may ask for a card to
   prove you are a person; the **free SQL offer does not charge it**.
2. Search for **SQL databases** → **+ Create**.
3. Pick a subscription and a resource group (create a new one, e.g. `expiryguard-rg`).
4. **Database name**: `ExpiryGuard`.
5. **Server**: **Create new**.
   - Server name: anything available, e.g. `expiryguard-sql-<yourname>` — this becomes
     `<name>.database.windows.net`, which is your `SQLSERVER_HOST`.
   - Authentication method: **Use SQL authentication**.
   - Server admin login: `egadmin`.
   - Password: a long one, write it down — this is `SQLSERVER_PASSWORD`.
   - Location: anywhere near you.
6. Under **Compute + storage** → **Configure database**, pick the **Free offer** (if you have no
   free DB yet) and **General Purpose – Serverless – Standard-series**. If the free option is
   greyed out you already have one in this subscription; pick the cheapest serverless option (it
   pauses when idle and costs nothing while paused).
7. Under **Networking**:
   - **Connectivity method**: Public endpoint.
   - **Firewall rules**: tick **Add current client IP address** (so SSMS can connect from your
     laptop) and **Allow Azure services and resources to access this server** (so Render can).
8. Leave the rest at defaults and click **Review + create** → **Create**.
9. When the deployment is done, open the SQL server resource (the `*.database.windows.net` one),
   not just the database, and copy the **Server name**.

### Test it from your laptop with SSMS

1. Open SSMS → **Connect** → **Database Engine**.
2. Server name: `expiryguard-sql-<yourname>.database.windows.net`.
3. Authentication: **SQL Server Authentication**.
4. Login: `egadmin`, password: the one you set.
5. **Connect**. Under **Databases** you should see `ExpiryGuard` (empty).

If SSMS refuses, add your public IP under the SQL server's **Networking → Firewall rules**.

---

## 2. Deploy the app (Render.com)

1. Push the current branch to GitHub (`git push`). The repository already is
   `https://github.com/Ahmad-Muavia/expiryguard`.
2. Sign in at <https://render.com> with your GitHub account. No card asked on the free tier.
3. **New +** → **Blueprint** → pick the `expiryguard` repository.
4. Render reads [`render.yaml`](../render.yaml) and offers one web service called `expiryguard`.
5. Four values are marked *secret* and must be typed in before Render starts the build:

   | Key                 | Value                                                    |
   |---------------------|----------------------------------------------------------|
   | `SQLSERVER_HOST`    | `expiryguard-sql-<yourname>.database.windows.net`        |
   | `SQLSERVER_DATABASE`| `ExpiryGuard`                                            |
   | `SQLSERVER_USER`    | `egadmin`                                                |
   | `SQLSERVER_PASSWORD`| the password from step 1.5                               |

6. Click **Apply**. The first build takes ~5 minutes (installs node_modules, runs `vite build`).
7. When the service is live, Render shows a URL like `https://expiryguard.onrender.com`.
   Open it: you land on the sign-in page.

On the first request the server connects to Azure SQL, creates the `store` schema, and runs the
migration. The next request is normal. If something goes wrong, the Render **Logs** tab shows the
error — usually a firewall rule or the password.

---

## 3. Set up the first store and user

Still inside the Render URL:

1. Click **Set up this store** on the sign-in page.
2. Fill in the store name and the first user (role: Management).
3. Sign in with that user. From **Users** you can now add inventory operators and shelf staff —
   every employee gets their own username and password and signs in from any device.

The data they enter and the stock they move are kept in the Azure SQL database. Anyone who signs
in sees the same, up-to-date numbers.

---

## 4. Day-to-day

- **Local work**: keep running `npm run dev` or `npm start` against your laptop's SSMS as before.
  Your `.env.local` has only the local keys, so `SQLSERVER_USER` is not set, and the server picks
  the Windows-Authentication driver. Your laptop and the cloud are two separate databases.
- **Deploy a change**: commit to `main` and push. Render rebuilds automatically.
- **Browse the cloud data in SSMS**: connect SSMS to the Azure server as in step 1. You can read
  every table and view, same as locally.
- **Rotating the password**: change it on the Azure SQL server → update `SQLSERVER_PASSWORD` in
  Render's **Environment** → click **Save, rebuild and deploy**.
- **Free limits**: the Azure free database pauses after one hour of no activity and resumes on the
  next query (a few seconds). The Render free service sleeps after 15 min. Both are fine for a
  demo; for always-on behaviour, upgrade either side.

---

## Troubleshooting

- *"The database cannot be reached"* in the UI → check the Render logs. Most often:
  - `Login failed for user 'egadmin'`: wrong `SQLSERVER_PASSWORD`.
  - `Cannot open server ... requested by the login. Client with IP address ... is not allowed`:
    enable **Allow Azure services and resources to access this server** in the Azure SQL
    **Networking** tab.
- *The first request is very slow* → Render woke up a sleeping service. The second request is
  normal.
- *A build fails with `msnodesqlv8`* → the package is in `optionalDependencies` and Render skips
  it on Linux. If it still runs, re-check that `optionalDependencies` is still in `package.json`.
