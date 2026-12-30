# The shuttle, by part of the business

Each folder holds the server side for one part. The pages people see are in `public/`
(`desk.html`, `driver.html`, `admin.html` …). The driver app is in `mobile/`.

| Folder | What's in it | Pages it serves |
|---|---|---|
| `sign-in/` | signing in, two-step codes, new-device email, forgotten passwords, first-run setup, removing staff | `login.html`, `reset.html`, `setup.html` |
| `front-desk/` | booking and changing rides, the desk board, the BDC call list, closed days, QR codes and share links, the paper run sheet | `advisor.html`, `desk.html`, `bdc.html` |
| `driver/` | shifts and breaks, location and the live map, ride offers, "I'm here", photos and tips, achievements, notes between drivers | `driver.html`, `team-map.html` (and the driver app) |
| `customer/` | the tracking page, the lobby kiosk, the booking page's look and address search | `track.html`, `kiosk.html`, `request.html`, `spectate.html` |
| `manager/` | reports and downloads, settings, vans, billing, the business phone, crew, trips, lost and found, vans out of service | `admin.html` |
| `parts/` | parts runs to shops | `parts*.html` |
| `owner/` | the Server page, businesses, payments, demo requests and prospects, owner emails, site watch | `admin.html` → Server |
| `nightly/` | timed jobs: end of shift, clearing old customer details, backups, the daily report | — |

The building blocks every part uses (database, sign-in checks, texts, email, maps, billing,
backups, updates) stay in `src/`.

**Safety net:** `test/access.test.js` tries every address the server answers without signing
in. Anything that answers a stranger and isn't on its public list fails the tests, so a new
or moved file can't quietly open customer information.
