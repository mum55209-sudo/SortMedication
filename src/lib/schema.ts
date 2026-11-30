// Database tables. Each entry in MIGRATIONS runs once, in order, and is
// recorded in schema_migrations. To change the database later, add a new
// entry at the end; never edit one that has already run.
//
// Every table that holds pharmacy data has a pharmacy_id column, and every
// query filters on it, so one pharmacy can never see another's records.

export const MIGRATIONS: string[] = [
  `
CREATE TABLE pharmacies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  license_number TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  expiry_warning_days INTEGER NOT NULL DEFAULT 30,
  subscription_status TEXT NOT NULL DEFAULT 'trialing',
  trial_ends_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE branches (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  branch_id TEXT REFERENCES branches(id),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE suppliers (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  strength TEXT NOT NULL DEFAULT '',
  form TEXT NOT NULL DEFAULT '',
  pack_size INTEGER NOT NULL DEFAULT 1,
  ndc TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'rx',
  dea_schedule TEXT NOT NULL DEFAULT 'none',
  reorder_level INTEGER NOT NULL DEFAULT 0,
  reorder_qty INTEGER NOT NULL DEFAULT 0,
  supplier_id TEXT REFERENCES suppliers(id),
  cost_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  sell_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  storage TEXT NOT NULL DEFAULT 'room',
  location TEXT NOT NULL DEFAULT '',
  archived BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX products_branch_idx ON products (pharmacy_id, branch_id);

CREATE TABLE batches (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  lot_number TEXT NOT NULL,
  expiry_date DATE NOT NULL,
  received_date DATE NOT NULL,
  supplier_id TEXT REFERENCES suppliers(id),
  invoice TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX batches_product_idx ON batches (product_id);

CREATE TABLE movements (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  batch_id TEXT NOT NULL REFERENCES batches(id),
  type TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX movements_batch_idx ON movements (batch_id);
CREATE INDEX movements_pharmacy_time_idx ON movements (pharmacy_id, created_at);

CREATE TABLE activity_log (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  user_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX activity_log_pharmacy_time_idx ON activity_log (pharmacy_id, created_at);
`,
  // 2: Sign in with Google. Google users may have no password, and a Google
  // sign-up is held in google_signups until they name their pharmacy.
  `
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users ADD COLUMN google_id TEXT UNIQUE;

CREATE TABLE google_signups (
  token_hash TEXT PRIMARY KEY,
  google_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`,
  // 3: Shipments (orders on their way from a supplier), so the app can warn
  // when one is late or has arrived. Plus two read-only views for looking at
  // the data in Supabase's Table Editor: inventory_counts (how much of each
  // product is on the shelf, and whether it is running low) and
  // shipment_warnings (shipments that are late or have just arrived).
  `
CREATE TABLE shipments (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  supplier_id TEXT REFERENCES suppliers(id),
  reference TEXT NOT NULL DEFAULT '',
  expected_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'delayed', 'arrived', 'cancelled')),
  delay_reason TEXT NOT NULL DEFAULT '',
  arrived_at TIMESTAMPTZ,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX shipments_branch_idx ON shipments (pharmacy_id, branch_id, status);

CREATE TABLE shipment_items (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  shipment_id TEXT NOT NULL REFERENCES shipments(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE INDEX shipment_items_shipment_idx ON shipment_items (shipment_id);

CREATE VIEW inventory_counts WITH (security_invoker = true) AS
SELECT p.pharmacy_id, p.branch_id, p.id AS product_id, p.name, p.strength, p.form, p.ndc,
       COALESCE(SUM(m.quantity), 0)::int AS on_hand,
       p.reorder_level,
       (p.reorder_level > 0 AND COALESCE(SUM(m.quantity), 0) <= p.reorder_level) AS running_low
  FROM products p
  LEFT JOIN movements m ON m.product_id = p.id
 WHERE p.archived = false
 GROUP BY p.id;

CREATE VIEW shipment_warnings WITH (security_invoker = true) AS
SELECT s.pharmacy_id, s.branch_id, s.id AS shipment_id, s.reference, s.expected_date, s.status,
       s.delay_reason, s.arrived_at, sup.name AS supplier_name,
       CASE WHEN s.status = 'arrived' THEN 'arrived' ELSE 'delayed' END AS alert
  FROM shipments s
  LEFT JOIN suppliers sup ON sup.id = s.supplier_id
 WHERE s.status = 'delayed'
    OR (s.status = 'ordered' AND s.expected_date < CURRENT_DATE)
    OR (s.status = 'arrived' AND s.arrived_at > now() - INTERVAL '7 days');
`,
  // 4: Basic patient records, and which patient a dispense was for. This is
  // protected health information under HIPAA: see "Patient information" in
  // the README before storing real patients.
  `
CREATE TABLE patients (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  date_of_birth DATE NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  allergies TEXT NOT NULL DEFAULT '',
  insurance_provider TEXT NOT NULL DEFAULT '',
  insurance_member_id TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX patients_name_idx ON patients (pharmacy_id, last_name, first_name);

ALTER TABLE movements ADD COLUMN patient_id TEXT REFERENCES patients(id);
CREATE INDEX movements_patient_idx ON movements (patient_id);
`,
  // 5: stock_record view for Supabase's Table Editor: every stock movement
  // labelled In (+) or Out (-), with how many units of that medication are in
  // stock right after it.
  `
CREATE VIEW stock_record WITH (security_invoker = true) AS
SELECT m.pharmacy_id, m.branch_id, m.product_id, p.name, p.strength, p.form, m.created_at,
       CASE WHEN m.quantity > 0 THEN 'In (+)' ELSE 'Out (-)' END AS direction,
       m.type, m.quantity,
       (SUM(m.quantity) OVER (PARTITION BY m.product_id ORDER BY m.created_at, m.id ROWS UNBOUNDED PRECEDING))::int AS in_stock_after,
       m.reference, m.note
  FROM movements m
  JOIN products p ON p.id = m.product_id;
`,
  // 6: Prescriptions, and removing patients. A removed patient is hidden but
  // kept, because pharmacies must keep dispensing records. A prescription is
  // for one patient and one medication; each dispense against it is a fill,
  // and it allows 1 + refills_allowed fills.
  `
ALTER TABLE patients ADD COLUMN removed BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE prescriptions (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  patient_id TEXT NOT NULL REFERENCES patients(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  rx_number TEXT NOT NULL,
  prescriber_name TEXT NOT NULL,
  prescriber_phone TEXT NOT NULL DEFAULT '',
  directions TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  refills_allowed INTEGER NOT NULL DEFAULT 0 CHECK (refills_allowed >= 0),
  date_written DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancel_reason TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (pharmacy_id, rx_number)
);
CREATE INDEX prescriptions_patient_idx ON prescriptions (patient_id);

ALTER TABLE movements ADD COLUMN prescription_id TEXT REFERENCES prescriptions(id);
CREATE INDEX movements_prescription_idx ON movements (prescription_id);
`,
  // 7: One prescription fill can take stock from several batches (soonest
  // expiry first). Every movement of the same fill shares a fill_id, so the
  // fill is counted once.
  `
ALTER TABLE movements ADD COLUMN fill_id TEXT;
`,
  // 8: A prescription can be transferred to another pharmacy when the
  // patient moves; it then can't be filled here.
  `
ALTER TABLE prescriptions DROP CONSTRAINT prescriptions_status_check;
ALTER TABLE prescriptions ADD CONSTRAINT prescriptions_status_check CHECK (status IN ('active', 'cancelled', 'transferred'));
ALTER TABLE prescriptions ADD COLUMN transferred_to TEXT NOT NULL DEFAULT '';
`,
  // 9: Card payments with Stripe. These link a pharmacy to its Stripe
  // customer and subscription, and remember when it next renews.
  `
ALTER TABLE pharmacies ADD COLUMN stripe_customer_id TEXT;
ALTER TABLE pharmacies ADD COLUMN stripe_subscription_id TEXT;
ALTER TABLE pharmacies ADD COLUMN subscription_renews_at TIMESTAMPTZ;
ALTER TABLE pharmacies ADD COLUMN subscription_cancel_at_period_end BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX pharmacies_stripe_subscription_idx ON pharmacies (stripe_subscription_id);
`,
  // 10: When a shipment arrives its items go straight into stock. Each item
  // remembers how many units came and which batch they went into, and each
  // stock movement remembers which shipment item it came from. The unique
  // index means one shipment item can only ever be added to stock once.
  `
ALTER TABLE shipment_items ADD COLUMN received_quantity INTEGER CHECK (received_quantity >= 0);
ALTER TABLE shipment_items ADD COLUMN batch_id TEXT REFERENCES batches(id);
ALTER TABLE movements ADD COLUMN shipment_item_id TEXT REFERENCES shipment_items(id);
CREATE UNIQUE INDEX movements_shipment_item_once ON movements (shipment_item_id) WHERE shipment_item_id IS NOT NULL;
`,
];

// The whole database as one SQL script, for pasting into Supabase's SQL
// Editor. It records each step in schema_migrations, so when the app starts
// it sees the tables are already there and doesn't create them again.
// docs/database.sql is this script; a test checks it stays up to date.
export function fullSchemaSql(): string {
  const parts = [
    "-- SortMed database. Paste all of this into Supabase's SQL Editor and click Run.",
    "-- Made from src/lib/schema.ts; don't edit by hand.",
    "-- Safe to run again on a database that already has some of it: steps already done are skipped.",
    "",
    "BEGIN;",
    "",
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());",
  ];
  MIGRATIONS.forEach((sql, index) => {
    const version = index + 1;
    parts.push(
      "",
      `-- Step ${version}`,
      "DO $do$",
      "BEGIN",
      `  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = ${version}) THEN`,
      "    EXECUTE $step$",
      sql.trim(),
      "    $step$;",
      `    INSERT INTO schema_migrations (version) VALUES (${version});`,
      "  END IF;",
      "END $do$;",
    );
  });
  parts.push(
    "",
    "-- Hide every table from Supabase's public Data API (the app connects directly and isn't affected).",
    "DO $$",
    "DECLARE t record;",
    "BEGIN",
    "  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity LOOP",
    "    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);",
    "  END LOOP;",
    "END $$;",
    "",
    "COMMIT;",
    "",
  );
  return parts.join("\n");
}
