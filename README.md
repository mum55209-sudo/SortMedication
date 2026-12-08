# SortMed

Stock-control software for independent US pharmacies, sold as a subscription
($80/month per pharmacy, 14-day free trial).

Each pharmacy gets its own private account with staff logins. The app tracks
every product and every batch (lot number and expiry date), warns when stock
runs low or is about to expire, and records every stock change in an audit
trail. It stores no patient details.

## What's in version 1

- **Sign up and log in**, with an email and password or with **Google**. A
  pharmacy signs up, gets a 14-day free trial (no card) and a "Main store"
  branch, and lands on its inventory. The owner adds staff with one of four roles:
  owner, pharmacist, technician or read-only.
- **Dashboard** with counts of products running low, batches expiring soon and
  expired batches, a **Warnings** list (each product running low, and each
  shipment that is late, delayed or has arrived), plus today's stock movements.
- **Inventory list**, searchable by name, NDC, barcode or shelf, with filters
  and sorting. A barcode scanner typing into the search box jumps straight to
  the product.
- **Add or remove medications**: "+ Add medication" on the Inventory page;
  "Remove medication" on a medication's page hides it from the inventory but
  keeps its stock history (needed for records), and "Restore medication"
  brings it back.
- **Products** with NDC, barcode, strength, form, pack size, category, DEA
  schedule (II–V), reorder level and quantity, supplier, prices, storage and
  shelf location.
- **Receive stock** into a batch (lot, expiry, invoice, supplier).
- **Shipments**: record an order you're expecting (supplier, order number,
  expected date, products). Mark it delayed (with a new date and reason),
  arrived or cancelled. A shipment past its expected date is flagged as late.
- **Stock out**: dispense, return to supplier, expired/destroyed, count
  adjustment, or move to another branch. Suggests the batch that expires
  first and refuses to take more than a batch holds. Schedule II adjustments
  and destruction need a pharmacist confirmation.
- **Reports**: reorder list by supplier, expiry report, stock valuation, and
  the audit log (stock movements and account activity). All download as CSV
  and print to PDF.
- **Ask AI**: a chat assistant (Google Gemini) that answers questions about
  stock, such as what is running low or expiring. See "AI assistant" below.
- **CSV import** of products, with optional opening stock.
- **Settings**: pharmacy details, expiry warning period (30 days by default),
  branches, staff, suppliers, subscription and password.
- **Patients**: basic details (name, date of birth, phone, address,
  allergies, insurance) and what has been dispensed to each patient. Start a
  dispense from the patient's page and the patient is saved with it. Hidden
  from read-only staff. See "Patient information" below before using it with
  real patients. **Remove patient** hides a patient and cancels their active
  prescriptions, but keeps their records; **Restore patient** brings them back.
- **Prescriptions**: add one from the patient's page (Rx number, medication,
  quantity, refills, prescriber, directions, date written). With **Fill it
  now** ticked (the default) it is filled straight away. **Fill** takes the
  prescribed quantity out of stock automatically, from the batches that
  expire soonest (never expired ones), and records it against the patient.
  If there isn't enough stock, nothing is taken and it says how much there
  is; the **In stock** column warns "Not enough" ahead of time. **Choose
  batch** fills from a batch you pick instead. When the fills run out it
  shows "No refills left". **Patient moving to another pharmacy?** under a
  prescription marks it "Transferred out" (with the new pharmacy's name) so
  it can't be filled here any more. If its last fill was never picked up
  (e.g. next month's refill was already prepared), tick **Put the last fill
  back in stock** and those units go back into the batches they came from. **Cancel** (with a reason) stops it. Schedule II
  prescriptions can't have refills. The Prescriptions page lists and searches
  them all.
- **In (+) and Out (−)**: stock coming in (Receive stock) is labelled "In
  (+)" and stock going out is labelled "Out (−)" across the app.
- **Stock record with running count**: every movement in a medication's
  history, the dashboard and the audit log shows "In stock after", the number
  of units on hand right after that In or Out. In Supabase, the
  `stock_record` view shows the same.
- **Trial ending**: after the trial, an unpaid pharmacy becomes read-only (it
  can still view and export everything).

### Not yet included

- Password reset by email (the owner resets staff passwords for now) and
  sending invitations by email.
- Limiting staff to particular branches (everyone sees all branches).
- A full controlled-substance (DEA) log, and links to tills, dispensing
  systems or wholesalers.

## How stock is stored

Stock levels are never typed in directly. Every change is a **movement**
(received +63, dispensed −21, and so on) and a batch's quantity is the sum of
its movements. That makes the movements table a complete, unchangeable audit
trail. Quantities are stored in single units (tablets, ml); prices are per
pack.

Every table carries the pharmacy's id and every query filters on it, so one
pharmacy can never see another's data.

## Running it on your computer

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm run dev
```

Then open http://localhost:3000 and sign up. With no `DATABASE_URL` set, the
app uses a built-in database stored in the `.data` folder, so there is nothing
else to install. Delete `.data` to start again from empty.

Other commands:

- `npm test` runs the automated tests.
- `npm run build` checks the whole app compiles, as Vercel will.

## Setting up the database (Supabase)

Online, the app keeps its data in a [Supabase](https://supabase.com) database
(Supabase runs a Postgres database for you). You only need to give the app
one line of text, the *connection string*. The app creates all its tables by
itself the first time it starts.

1. Go to https://supabase.com, click **Start your project** and sign in (you
   can use your GitHub account).
2. Click **New project**. Pick a name (for example `sortmed`), make up a
   strong **database password** and save it somewhere safe, and choose the
   region closest to your pharmacies (for the USA, **East US**). Click
   **Create new project** and wait a minute or two.
3. At the top of the project page click **Connect**. Under **Connection
   string**, choose **Transaction pooler** (port `6543`). Copy the line, which
   looks like
   `postgresql://postgres.abcdefgh:[YOUR-PASSWORD]@aws-0-us-east-1.pooler.supabase.com:6543/postgres`.
4. Replace `[YOUR-PASSWORD]` (including the square brackets) with the database
   password from step 2. This full line is your `DATABASE_URL`. Keep it
   private: anyone with it can read and change the data.
5. Put it in Vercel (below). To try Supabase from your own computer too, copy
   `.env.example` to `.env.local` and paste it after `DATABASE_URL=`.

**Prefer to create the tables yourself?** Open **SQL Editor** in Supabase,
paste in everything from [`docs/database.sql`](docs/database.sql) and click
**Run**. It is safe to run again after an update: steps already in your
database are skipped and only the new ones are added. The app sees the tables are
there and won't make them again. (After changing `src/lib/schema.ts`, run
`npm run db:sql` to update that file.)

When the app has started once, open **Table Editor** in Supabase and you will
see its tables (`pharmacies`, `products`, `batches`, `movements`,
`shipments`, `patients` and so on). Two read-only views are handy to look at there:
`inventory_counts` (how many units of each product are on the shelf, and
whether it is running low) and `shipment_warnings` (shipments that are late,
delayed or have just arrived).

The app talks to the database directly and does not use Supabase's own web
API, so it switches on *row level security* for every table. That keeps the
data hidden from that API; you don't need to set up any rules. Connections are
encrypted. For the strictest certificate check, download the certificate from
**Project Settings > Database > SSL configuration** and add its text as
`DATABASE_CA_CERT` (optional).

## Patient information (HIPAA)

Patient names, dates of birth, allergies and what was dispensed to whom are
*protected health information* under HIPAA, the US health privacy law. Storing
them for pharmacies makes SortMed a "business associate", so before
real patients go in:

1. **Sign a BAA with Supabase.** A Business Associate Agreement is a contract
   saying Supabase will protect the data. Supabase only offers one on its
   **Team plan or higher, with the HIPAA add-on** (Dashboard > Organization
   settings > Billing; see supabase.com/docs/guides/security/hipaa-compliance).
   Vercel also needs a BAA (Enterprise plan or its HIPAA add-on) because
   patient details pass through it.
2. **Sign a BAA with each pharmacy** that uses the patient pages.
3. **Keep access tight.** Only owners, pharmacists and technicians can open
   Patients; give read-only to anyone who doesn't need it. Each patient
   record added or changed is written to the audit log (without the health
   details themselves).

Until then, use made-up test patients only.

## Putting it online (Vercel)

1. In Vercel, import this GitHub repository as a new project.
2. In the project's **Settings > Environment Variables**, add `DATABASE_URL`
   with your Supabase connection string from the steps above.
3. Deploy (or **Redeploy** if it was already deployed). The database tables
   are created automatically on first use.

## Sign in with Google

The "Sign up with Google" and "Sign in with Google" buttons need two keys
from Google. Until they are added, the buttons explain that Google sign-in
isn't switched on yet, and email and password still work.

Getting the keys takes about 10 minutes and is free:

1. Go to https://console.cloud.google.com and sign in with your Google
   account. If asked, agree to the terms.
2. At the top, click the project picker, then **New project**. Name it
   `SortMed` and click **Create**. Make sure it is selected.
3. In the search bar, type **Google Auth Platform** and open it. Click
   **Get started**. Fill in the app name (`SortMed`) and your support
   email, choose **External** for the audience, add your email as the contact,
   agree, and click **Create**.
4. In the left menu, open **Clients**, then **Create client**.
   - Application type: **Web application**. Name: `SortMed`.
   - Under **Authorised redirect URIs**, click **Add URI** and paste
     `http://localhost:3000/auth/google/callback`. When the app is online,
     add a second one with your real address, for example
     `https://sortmed.vercel.app/auth/google/callback`.
   - Click **Create**.
5. Google shows a **Client ID** and a **Client secret**. Copy both. Keep the
   secret private, like a password.
6. On your computer, put them in a file called `.env.local` next to
   `package.json` (copy `.env.example` to start):

   ```
   GOOGLE_CLIENT_ID=paste-the-client-id-here
   GOOGLE_CLIENT_SECRET=paste-the-client-secret-here
   ```

   On Vercel, add the same two under **Settings → Environment Variables**,
   plus `APP_URL` set to your site address (for example
   `https://sortmed.vercel.app`), then redeploy.
7. Restart the app (`npm run dev`) and press "Sign up with Google".

While Google lists the app as "Testing", only the Google accounts you add
under **Audience → Test users** can sign in. When you are ready for any
pharmacy to use it, click **Publish app** on the Audience page.

How it works: a new person picks their Google account, then types their
pharmacy's name, and the account is made with a 14-day trial. If someone
already has an email login with the same address, Google signs them into
that login. People who signed up with Google can also set a password under
Settings → My account.

## Card payments (Stripe)

Settings → Subscription has a **Subscribe with card** button. It sends the
owner to Stripe's own secure checkout page, so card numbers never touch
SortMed. Any free-trial days left carry over, so the card is first charged
when the trial ends. Owners can later press **Manage card, invoices or
cancel** to use Stripe's customer portal. Until the Stripe keys are added,
the button is hidden and the page says to contact us.

Use Stripe's **test mode** to practise: it looks real but no money moves.

1. Make a free account at https://dashboard.stripe.com/register. You can
   skip the business details: test mode works straight away. Make sure the
   **Test mode** switch (top right) is on for every step below.
2. **Product:** open **Product catalog → Add product**. Name it
   `SortMed subscription`, choose **Recurring**, price `80.00` USD,
   billing period **Monthly**, and save. Open the product and copy the
   **price ID** under Pricing (it starts with `price_`, not `prod_`). You
   don't need to add a trial here: the app sends the trial days itself.
3. **Secret key:** open **Developers → API keys** and reveal the
   **Secret key** (starts with `sk_test_`). Keep it private.
4. **Webhook:** open **Developers → Webhooks → Add destination**. Pick
   these events: `checkout.session.completed`,
   `customer.subscription.created`, `customer.subscription.updated` and
   `customer.subscription.deleted`. Choose **Webhook endpoint** and paste
   `https://sort-medi.vercel.app/api/stripe/webhook` (the /setup-check page
   shows this address too). Save, then reveal and copy the **Signing
   secret** (starts with `whsec_`).
5. **Customer portal:** open **Settings → Billing → Customer portal** and
   click **Save** (or **Activate test link**), so the Manage button works.
6. In Vercel, open the project's **Settings → Environment Variables** and
   add `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` and `STRIPE_WEBHOOK_SECRET`.
   To show the card form inside SortMed (Stripe's "embedded form"), also
   add `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`: the **Publishable key** from
   Developers → API keys (starts with `pk_test_`). Without it, owners pay
   on Stripe's own checkout page instead. Then **Redeploy**.
7. Open `/setup-check`. It asks Stripe whether the key, price, customer
   portal and webhook are all right, and says exactly what to fix if not.
   When all the Stripe rows are ticked, Then sign in as an
   owner, go to Settings → Subscription and press **Subscribe with card**.
   Pay with card `4242 4242 4242 4242`, any future date, any 3-digit code
   and any ZIP. You come back to SortMed with the subscription active.
   Other test cards: `4000 0000 0000 0002` is declined,
   `4000 0025 0000 3155` asks for an extra bank check.

What the statuses mean: **trialing** is the free trial with no card yet,
**active** is subscribed (including the trial days after subscribing),
**past_due** means a card payment failed and Stripe is retrying (the app
still works and shows a warning), and **cancelled** makes the pharmacy
read-only (data can still be viewed and exported).

When you're ready for real money, finish your business details in Stripe,
switch Test mode off, make the same product, webhook and portal in live
mode, and replace the three values in Vercel with the live ones.

## Can't sign in?

- **After the free trial:** you can always sign in. The account becomes
  read-only until you subscribe, and Settings → Subscription still works.
- **"Couldn't reach the database":** Supabase pauses free projects after
  about a week without use. Open https://supabase.com/dashboard, pick the
  project and click **Restore project**, wait a few minutes, then sign in.
- **Locked out (owner forgot the password):** for a test account, the
  quickest fix is to sign up again with a different email. Staff
  passwords can be reset by the owner in Settings → Staff.
- Always use the main address, https://sort-medi.vercel.app. Older
  preview links can point at old versions of the app.

## Showing the app to someone (for example a grader)

Anyone can sign up at https://sort-medi.vercel.app/signup and gets their
own pharmacy with a 14-day free trial and every feature switched on. On
the empty Inventory page they can press **Load sample data** to fill it
with made-up medications, stock, patients and prescriptions, so the
dashboard, warnings, reports and prescriptions all have something to show.
After 14 days their pharmacy turns read-only (still viewable).

## AI assistant (Google Gemini)

The **Ask AI** page lets staff ask questions about stock in plain English,
such as "What's running low?", "What expires in the next 30 days?" or "What
should I reorder?". Google Gemini writes the answers.

To switch it on:

1. Go to https://aistudio.google.com and sign in with a Google account.
2. Click **Get API key**, then **Create API key**. Copy the key. Treat it like
   a password: don't share it or put it in the code.
3. In Vercel, open the project, then **Settings > Environment Variables**.
   Add `GEMINI_API_KEY` with the key as its value, then redeploy.
   (On your own computer, put `GEMINI_API_KEY=...` in a file called
   `.env.local` and restart `npm run dev`.)
4. Optional: `GEMINI_MODEL` picks the model. If it's empty, the app uses
   `gemini-flash-latest` (Google's current Flash model), falling back to
   `gemini-2.5-flash`, the lighter `gemini-flash-lite-latest` and
   `gemini-2.5-flash-lite`, then `gemini-2.0-flash`. A busy model gets one
   retry, then the app moves to the next model.

If Ask AI shows an error, it now says the reason and Google's own words
(wrong key, free limit reached, model not found). In Vercel, open the
project, then **Logs**, to see the same message for each question.

How it works: the page sends the question to `/api/assistant` on our own
server. The server looks up only the records that match the question, from
the signed-in pharmacy and branch (medications, batches, open shipments and
the drug reference), gives each one an ID like `[P1]`, and asks Gemini to
answer **only** from those records. If the answer isn't in them, Gemini says
"I couldn't find this" instead of guessing. Under each answer, the page lists
the records it used, each linking to that record. The code is in
`src/lib/grounding.ts`.

**Photos and PDFs:** staff can tap **Take photo** (opens the camera on a
phone) or **Upload photo or PDF** instead of typing, for example a medicine
pack, a delivery slip or a supplier invoice. Files must be JPEG, PNG, WEBP,
HEIC or PDF and under 4 MB (Vercel won't accept bigger uploads; big phone
photos are shrunk in the browser first). The server sends the file to Gemini
inside the request to read it, then looks up the matching records and answers
as usual. Files are never saved: not in the database, not on disk, and not in
Google's Files API. Blurry photos, files that aren't a pharmacy document, and
anything that shows patient details are turned away with a friendly message.
The code is in `src/lib/upload.ts`. The key stays on the server, so it never reaches
anyone's browser.

**Privacy:** the assistant never sends patient details (names, birth dates,
allergies, insurance, Rx numbers) or staff details to Gemini. Don't paste
patient information into the question box either. Sending patient data to
Gemini would first need a HIPAA business associate agreement with Google
(available on paid Google Cloud / Vertex AI, not the free AI Studio key).

Gemini can make mistakes, so staff should check the stock pages before acting.

## Where things are

- `src/lib/domain.ts`: business rules (roles, warnings, trial length, price).
- `src/lib/stock.ts`: products, batches, movements and reports.
- `src/lib/accounts.ts`: pharmacies, staff logins and sessions.
- `src/lib/google.ts` and `src/app/auth/google/`: Sign in with Google.
- `src/lib/schema.ts`: the database tables.
- `src/app/`: the pages. `src/app/actions.ts` handles every form.
