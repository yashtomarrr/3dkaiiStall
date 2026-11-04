# 3dkaii Stall Tool

A phone-first app for tracking stock, sales and event profit at a 3dkaii stall.
3 or 4 sellers use it at the same time on their own phones, and a free Google
Sheet keeps every phone in step.

- Plain HTML, CSS and JavaScript. No build step, no database, no paid services.
- Works offline. Every sale is saved on the phone first and uploads when the
  network comes back.
- Install it on the home screen (it is a PWA).

| File | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The app |
| `manifest.json`, `sw.js`, `icons/` | Home-screen install and offline support |
| `Code.gs` | The Google Apps Script that reads and writes the Sheet |

---

## 1. Set up the Google Sheet (once)

1. Go to <https://sheets.new> and create a sheet. Name it something like
   **3dkaii Stall Data**.
2. Click **Extensions → Apps Script**.
3. Delete the code already in the editor, then paste in all of `Code.gs`.
4. Near the top, change the sync key to a long secret only your team knows:
   ```js
   var SYNC_KEY = 'pick-a-long-random-secret-here';
   ```
5. Click **Save** (the disk icon).
6. Optional: choose `setup` in the function dropdown and click **Run**. This
   creates the tabs `Products`, `Events`, `Sales`, `Expenses`, `Sellers` and
   `Days`. They are also created automatically on the first sync. Google will
   ask you to authorise the script. Choose your account, then
   **Advanced → Go to (project) → Allow**.
7. Click **Deploy → New deployment**.
   - Click the gear next to "Select type" and choose **Web app**.
   - **Execute as: Me**
   - **Who has access: Anyone**
   - Click **Deploy**, and authorise again if asked.
8. Copy the **Web app URL**. It ends in `/exec`.

## 2. Connect every phone

On each phone, open the app, log in, pick your name, then go to **Settings**:

1. Paste the Web app URL into **Apps Script URL**.
2. Type the same **Sync key** you set in `Code.gs`.
3. Tap **Save**, then **Test connection**. It should say "Connected to the Sheet".

The dot in the header shows the sync status:

- **Green**: everything is in the Sheet.
- **Orange**: some changes are waiting to upload. The number tells you how many.
- **Red**: sync failed. Tap the dot to retry, and see Settings for the reason.
- **Grey**: not linked yet.

To skip pasting the URL on every phone, put it in `app.js`:
`CONFIG.SCRIPT_URL = 'https://script.google.com/macros/s/…/exec'`.
Each phone still needs the sync key.

## 3. Changing `Code.gs` later (keep the same URL)

If you edit `Code.gs`, for example to change `SYNC_KEY`:

1. Save in the Apps Script editor.
2. Go to **Deploy → Manage deployments**.
3. Select your web app deployment and click the **pencil (Edit)**.
4. Under **Version**, choose **New version**, then click **Deploy**.

The URL stays the same, so the phones need no changes. The only exception is a
new `SYNC_KEY`, which you type into each phone's Settings. Do not use
**New deployment** for this, because that creates a new URL.

## 4. Set the password

The password is set in `app.js` (`CONFIG.PASSWORD_HASH`). To change it:

1. Make the SHA-256 hash of your new password. The easiest way is to open the
   browser console (F12) on any https page and run:
   ```js
   crypto.subtle.digest('SHA-256', new TextEncoder().encode('your new password'))
     .then(b => console.log([...new Uint8Array(b)].map(x => x.toString(16).padStart(2,'0')).join('')))
   ```
2. In `app.js`, replace the value of `CONFIG.PASSWORD_HASH` with the hash that
   was printed.
3. Redeploy the site (see below).

**Settings → Password** changes the password on one phone only. Use it if a
single phone needs a different password.

Note: this password keeps casual users out of the app. It is not bank-grade
security, because the hash is in public code. The data is protected by the
`SYNC_KEY` in `Code.gs`, which never appears in the site code.

## 5. Deploy free on GitHub Pages

1. Create a new repository on GitHub, for example `3dkaii-stall`.
2. Upload every file in this folder, including the `icons` folder. Use
   **Add file → Upload files** on GitHub, or run:
   ```bash
   git init
   git add .
   git commit -m "3dkaii stall tool"
   git branch -M main
   git remote add origin https://github.com/<you>/3dkaii-stall.git
   git push -u origin main
   ```
3. In the repository, go to **Settings → Pages**, set Source to
   **Deploy from a branch**, choose **main** and **/(root)**, then click **Save**.
4. After about a minute the site is live at
   `https://<you>.github.io/3dkaii-stall/`.
5. On each phone, open that link in Chrome and choose **Add to Home screen**.
   On iPhone, open it in Safari and tap **Share → Add to Home Screen**.

Netlify also works. Drag this folder onto <https://app.netlify.com/drop>.

**Updating the app:** push the changed files. Phones pick up the new version
the second time they open the app, because the first open downloads it in the
background. To force an update right away, change `VERSION` in `sw.js`.

---

## Using it at the stall

1. **Stock**: add every product with its selling price, an optional cost price,
   how many you have, a category, and an optional photo. Photos stay on the
   phone that took them and are never uploaded.
2. **Events → New event**: enter the name, location, dates and stall fee.
   Then open **Opening stock** and tap **Copy from inventory**, or type how many
   of each product you are carrying.
3. Tap **Sell here** so the event appears in the header. Each phone chooses
   its own active event.
4. **Sell**: one tap sells one unit. Use **+ / −** to sell several units per
   tap, or press and hold a card to set the quantity, a discount or a custom
   price. Payment goes back to Cash after every sale. **Undo last sale** takes
   back the most recent sale made on this phone.
   - **Selling for a past day:** tap the date button next to the search box
     (it says **Today**) and pick Yesterday, one of the event's days, or any
     earlier date. Future dates are not allowed. A yellow banner shows while
     you are on a past date. Tap **Back to today** when you're done. The date
     also goes back to today whenever the app is reopened, so it can't be left
     on the wrong day by accident. Sales entered this way show "added (date)"
     in the sale list.
5. **Today**: totals for the chosen day, cash and UPI, sales per seller, and
   the full sale list. You can delete a sale here. **Close day** saves a
   summary of that day. Use the date button to look at, or close, an earlier
   day.
6. **Events → Report**: profit for one event, with CSV export and a printable
   summary. **Events → Compare** ranks every event.

### How the numbers are worked out

- **Stock left** is always calculated and never typed over:
  units owned − every non-deleted sale from every phone. At an event with
  opening stock it is opening stock − that event's sales.
- **Net profit** = revenue − cost of goods sold − stall fee − expenses.
  Cost of goods sold uses each sale's cost price, so add cost prices to your
  products.
- When you edit a product's "Stock left now", the app stores
  stock left + units already sold, so sales made on other phones still count.

### How sync stays safe

- Every record has a UUID and an `updatedAt` time. `Code.gs` updates the row
  with the same id (an upsert), so a retried upload never creates a duplicate.
- Deletes are soft: the row gets `deleted = true` and the delete reaches every
  phone.
- When two phones edit the same record, the newer edit wins.
- `LockService` makes uploads from several phones run one at a time.
- Uploads use `Content-Type: text/plain`, which avoids the CORS preflight that
  Apps Script cannot answer.
- The app downloads changes every 45 seconds and whenever it is reopened.

## Backups

**Settings → Backup** can:

- **Export all data (JSON)**: a full backup, including photos.
- **Export sales (CSV)**: opens in Excel or Sheets.
- **Import JSON backup**: merges a backup into this phone. Newer records win.
- **Reset data on this phone**: asks twice. It clears this phone only and then
  downloads everything again from the Sheet. The Sheet is never touched.

## Troubleshooting

- **"Sync key does not match"**: the key on the phone differs from `SYNC_KEY`
  in `Code.gs`, or you changed `Code.gs` without publishing a new version
  (see section 3).
- **"Script URL did not return data"**: the deployment access is not
  **Anyone**, or the URL is not the `/exec` one.
- **The orange count never goes down**: the phone is offline or the venue
  network blocks Google. Sales are safe on the phone. Tap the dot once you have
  signal.
- **No "Add to Home screen" or offline mode over a LAN address**
  (`http://192.168…`): phones only allow install and offline mode on https.
  Use the GitHub Pages link.
