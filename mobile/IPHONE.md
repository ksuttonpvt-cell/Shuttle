# Putting the driver app on iPhones

Android drivers already get the app (and its updates) from your shuttle PC. iPhones only install apps
through Apple, so iPhone drivers need one extra setup, done once. After that, every change to the app
that reaches `main` is sent to Apple by the **Driver app** build on its own, like Android.

Until then, iPhone drivers can use the web version: open `turaslubtha.com/driver` in Safari, tap
Share → **Add to Home Screen**.

## What it costs and how long it takes

- **Apple Developer Program:** $99 a year.
- **Signing up as a company** (recommended: the app shows your company name, not your own) needs a
  free **D-U-N-S number** for the business. Apple checks it, which can take a few days to two weeks.
  Signing up as yourself is quicker, but the App Store then shows your personal name.
- The first app review by Apple usually takes a day or two.

## 1. Join the Apple Developer Program

1. On a computer, go to **developer.apple.com/programs/enroll** and sign in with the Apple ID the
   business will keep (not a driver's).
2. Choose **Organization** (or Individual), fill in the details, and pay.
3. When Apple approves it, open **developer.apple.com/account** → **Membership details** and note the
   **Team ID** (10 letters and numbers, like `A1B2C3D4E5`).

## 2. Make the app's page in App Store Connect

1. Go to **appstoreconnect.apple.com** → **Apps** → **+** → **New App**.
2. Platform **iOS**, name **Turas Lúbtha Driver** (or your own), primary language English (U.S.).
3. **Bundle ID:** pick `com.turaslubtha.driver`. If it isn't in the list, first add it at
   developer.apple.com/account → **Identifiers** → **+** → **App IDs**, with that exact ID.
4. SKU: anything, like `turas-driver`.

## 3. Make a key so the build can send the app to Apple

1. In App Store Connect: **Users and Access** → **Integrations** → **App Store Connect API** →
   **Team Keys** → **+**.
2. Name it `GitHub build`, access **Admin** (it needs Admin to make the signing certificate by itself).
3. **Download** the key file (`AuthKey_….p8`). Apple lets you download it only once, so keep it safe.
4. Note the **Key ID** (next to the key) and the **Issuer ID** (at the top of that page).

## 4. Save four secrets in GitHub

In the repository on GitHub: **Settings** → **Secrets and variables** → **Actions** → **New repository
secret**, four times:

| Name | What to paste |
|---|---|
| `APPLE_TEAM_ID` | the Team ID from step 1 |
| `ASC_KEY_ID` | the Key ID from step 3 |
| `ASC_ISSUER_ID` | the Issuer ID from step 3 |
| `ASC_KEY_P8` | everything inside the `.p8` file, opened in a text editor (from `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----`) |

Never paste these anywhere else (chats, emails, the code).

## 5. Run the build

First, under **Settings → Secrets and variables → Actions → Variables**, add `IOS_BUILDS` = `on`, so every
change to the app builds the iPhone version too (each build counts as about 50 of GitHub's free minutes).

GitHub → **Actions** → **Driver app** → **Run workflow** (on `main`). The **ios** part now signs the
app and sends it to Apple. About 15 minutes later it shows in App Store Connect → your app →
**TestFlight**.

The first signed run is the first time this step meets a real Apple account. If it stops with an
error, copy the red lines from the **ios** part and ask for a fix: it's usually one setting.

## 6. Get it onto drivers' iPhones

**Quickest: TestFlight** (Apple's app for trying apps, free from the App Store).

1. App Store Connect → your app → **TestFlight** → **External Testing** → **+** to make a group
   (like *Drivers*), add the build, and answer the short questions. Apple checks this first build
   (usually within a day).
2. Turn on **Public Link** and send that link to your iPhone drivers. They install TestFlight, tap the
   link, then **Install**.
3. TestFlight builds stop working after 90 days. Every new build from `main` replaces the old one,
   so drivers who keep TestFlight's automatic updates on are fine.

**Later: the App Store.** Same build, no 90-day limit, and drivers just search for it.

1. App Store Connect → your app → the version page: add screenshots (a build with made-up data makes
   them: see *Working on the app* in the main README), a description, a support address, and the
   privacy answers (location: used only while on shift, linked to the driver; not used for tracking
   or ads).
2. **App Review notes:** say it's for shuttle drivers at businesses that use Turas Lúbtha, that the
   van's location is shared only while the driver is on shift (and why it continues in the background:
   so the desk and customers see the van while Maps is open), and give Apple a **driver sign-in on a
   test business with made-up rides**. Without a working sign-in, Apple turns the app down.
3. Choose the build and **Submit for Review**.

If you'd rather not have the app public, ask Apple for **unlisted** distribution (a short request
form on developer.apple.com): the app then can't be found by searching, only by its link.

## What happens after setup

- Changes to the app (`mobile/`) that reach `main` build and go to TestFlight on their own.
- The App Store version updates only when you submit a new version for review (step 6, *Later*).
- Android keeps updating from your shuttle PC, as before.
