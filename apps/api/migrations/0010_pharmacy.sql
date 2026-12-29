-- In-house pharmacy: medicine master, suppliers, purchases with batches and
-- expiry, batch-wise stock, GST sale bills, returns, adjustments and
-- purchase orders. Quantities are in units (tablets, bottles); a pack has
-- `pack_size` units. Prices are paise-free rupees with 2 decimals (REAL).

CREATE TABLE pharmacy_items (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,                -- brand, e.g. "Pregaba 75"
  generic       TEXT NOT NULL DEFAULT '',     -- salt, e.g. "Pregabalin 75 mg"
  strength      TEXT NOT NULL DEFAULT '',
  form          TEXT NOT NULL DEFAULT 'tablet', -- tablet, capsule, syrup, injection, cream, drops, other
  pack_size     INTEGER NOT NULL DEFAULT 10,  -- units per pack/strip
  unit          TEXT NOT NULL DEFAULT 'tab',  -- tab, cap, ml, bottle, vial, tube
  manufacturer  TEXT NOT NULL DEFAULT '',
  hsn           TEXT NOT NULL DEFAULT '3004',
  gst_rate      REAL NOT NULL DEFAULT 12,     -- %, MRP is GST-inclusive
  mrp           REAL,                         -- per pack, latest
  schedule      TEXT NOT NULL DEFAULT '',     -- '', H, H1, X
  reorder_level INTEGER NOT NULL DEFAULT 0,   -- units; at or below this it goes on the order list
  rack          TEXT NOT NULL DEFAULT '',
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_ph_items_name ON pharmacy_items(name);
CREATE INDEX idx_ph_items_generic ON pharmacy_items(generic);

CREATE TABLE pharmacy_suppliers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  gstin       TEXT NOT NULL DEFAULT '',
  dl_no       TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  address     TEXT NOT NULL DEFAULT '',
  lead_days   INTEGER NOT NULL DEFAULT 3,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE pharmacy_purchases (
  id             TEXT PRIMARY KEY,
  supplier_id    TEXT NOT NULL REFERENCES pharmacy_suppliers(id),
  invoice_no     TEXT NOT NULL,
  invoice_date   TEXT NOT NULL,
  order_id       TEXT,                        -- purchase order it fulfils
  taxable        REAL NOT NULL DEFAULT 0,
  gst            REAL NOT NULL DEFAULT 0,
  total          REAL NOT NULL DEFAULT 0,
  note           TEXT,
  created_by     TEXT REFERENCES users(id),
  created_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_ph_purchase_invoice ON pharmacy_purchases(supplier_id, invoice_no);

CREATE TABLE pharmacy_batches (
  id             TEXT PRIMARY KEY,
  item_id        TEXT NOT NULL REFERENCES pharmacy_items(id),
  batch          TEXT NOT NULL,
  expiry         TEXT NOT NULL,               -- YYYY-MM (last day of month)
  mrp_unit       REAL NOT NULL,               -- MRP per unit, GST inclusive
  cost_unit      REAL NOT NULL DEFAULT 0,     -- purchase rate per unit, before GST
  gst_rate       REAL NOT NULL,
  qty            INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0), -- units on hand; a sale that would go below 0 fails as a whole
  purchase_id    TEXT REFERENCES pharmacy_purchases(id),
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_ph_batches_item ON pharmacy_batches(item_id, expiry);

CREATE TABLE pharmacy_purchase_lines (
  id           TEXT PRIMARY KEY,
  purchase_id  TEXT NOT NULL REFERENCES pharmacy_purchases(id),
  item_id      TEXT NOT NULL REFERENCES pharmacy_items(id),
  batch_id     TEXT NOT NULL REFERENCES pharmacy_batches(id),
  packs        REAL NOT NULL,
  free_packs   REAL NOT NULL DEFAULT 0,
  rate_pack    REAL NOT NULL,               -- purchase rate per pack, before GST
  mrp_pack     REAL NOT NULL,
  discount_pct REAL NOT NULL DEFAULT 0,
  gst_rate     REAL NOT NULL,
  taxable      REAL NOT NULL,
  gst          REAL NOT NULL
);

CREATE TABLE pharmacy_sales (
  id             TEXT PRIMARY KEY,
  number         TEXT NOT NULL UNIQUE,        -- PH/26-27/0001
  date           TEXT NOT NULL,
  appointment_id TEXT REFERENCES appointments(id),
  patient_id     TEXT REFERENCES patients(id),
  customer_name  TEXT NOT NULL,
  customer_phone TEXT,
  doctor_name    TEXT,
  prescription_ids TEXT NOT NULL DEFAULT '[]',
  taxable        REAL NOT NULL,
  cgst           REAL NOT NULL,
  sgst           REAL NOT NULL,
  discount       REAL NOT NULL DEFAULT 0,     -- rupees, already inside the line amounts
  round_off      REAL NOT NULL DEFAULT 0,
  total          INTEGER NOT NULL,            -- rupees, rounded
  pay_mode       TEXT NOT NULL,               -- checkout (added to the visit bill), cash, upi, card
  status         TEXT NOT NULL DEFAULT 'paid', -- paid, cancelled
  share_token    TEXT NOT NULL,
  returned       REAL NOT NULL DEFAULT 0,     -- refunded through returns
  created_by     TEXT REFERENCES users(id),
  created_at     TEXT NOT NULL,
  cancelled_reason TEXT
);
CREATE INDEX idx_ph_sales_date ON pharmacy_sales(date);
CREATE INDEX idx_ph_sales_appt ON pharmacy_sales(appointment_id);

CREATE TABLE pharmacy_sale_lines (
  id           TEXT PRIMARY KEY,
  sale_id      TEXT NOT NULL REFERENCES pharmacy_sales(id),
  item_id      TEXT NOT NULL REFERENCES pharmacy_items(id),
  batch_id     TEXT NOT NULL REFERENCES pharmacy_batches(id),
  name         TEXT NOT NULL,
  hsn          TEXT NOT NULL,
  batch        TEXT NOT NULL,
  expiry       TEXT NOT NULL,
  schedule     TEXT NOT NULL DEFAULT '',
  qty          INTEGER NOT NULL,
  mrp_unit     REAL NOT NULL,
  discount_pct REAL NOT NULL DEFAULT 0,
  gst_rate     REAL NOT NULL,
  taxable      REAL NOT NULL,
  cgst         REAL NOT NULL,
  sgst         REAL NOT NULL,
  amount       REAL NOT NULL,               -- GST inclusive, after discount
  returned_qty INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_ph_sale_lines_sale ON pharmacy_sale_lines(sale_id);
CREATE INDEX idx_ph_sale_lines_item ON pharmacy_sale_lines(item_id);

CREATE TABLE pharmacy_returns (
  id          TEXT PRIMARY KEY,
  number      TEXT NOT NULL UNIQUE,         -- CN/26-27/0001 (credit note)
  sale_id     TEXT NOT NULL REFERENCES pharmacy_sales(id),
  lines       TEXT NOT NULL,                -- JSON [{lineId, qty, amount, taxable, cgst, sgst}]
  total       REAL NOT NULL,
  reason      TEXT,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL
);

-- Every stock change, for the ledger and audits.
CREATE TABLE pharmacy_moves (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  item_id    TEXT NOT NULL,
  batch_id   TEXT NOT NULL,
  qty        INTEGER NOT NULL,              -- + in, - out
  kind       TEXT NOT NULL,                 -- purchase, sale, return, adjust, expired, cancel, opening
  ref_id     TEXT,
  note       TEXT,
  user_id    TEXT
);
CREATE INDEX idx_ph_moves_item ON pharmacy_moves(item_id, at);
CREATE INDEX idx_ph_moves_kind ON pharmacy_moves(kind, at);

CREATE TABLE pharmacy_orders (
  id           TEXT PRIMARY KEY,
  number       TEXT NOT NULL UNIQUE,        -- PO/26-27/0001
  supplier_id  TEXT NOT NULL REFERENCES pharmacy_suppliers(id),
  lines        TEXT NOT NULL,               -- JSON [{itemId, name, packs, note}]
  status       TEXT NOT NULL DEFAULT 'draft', -- draft, sent, received, cancelled
  note         TEXT,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- Store details printed on every GST bill.
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('pharmacy',
 '{"storeName":"Daksh Medical Store","address":"DSP Neuro Center, New I.T.I. Road, Haldwani (Nainital), Uttarakhand 263139","phone":"917055595111","gstin":"","dlNos":"","stateCode":"05","stateName":"Uttarakhand","pharmacist":"","terms":"Goods once sold will be taken back only within 7 days with the bill. Please check the batch and expiry.","lowStockDays":30,"nearExpiryDays":90}',
 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- Pharmacy staff get the new right.
UPDATE users SET permissions = json_insert(permissions, '$[#]', 'pharmacy.manage')
  WHERE role = 'staff' AND staff_type = 'pharmacy' AND permissions NOT LIKE '%pharmacy.manage%';
