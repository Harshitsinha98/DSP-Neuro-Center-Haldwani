-- Barcodes for the pharmacy (Daksh Medical Store), Marg-style:
-- * the company's barcode on a strip / box (EAN-13, GTIN in a GS1 QR / DataMatrix) is linked to a medicine;
-- * our own barcode per batch (DK0000001…) printed on a sticker for packs without one;
-- * a phone can act as the scanner for a computer at the counter (scan relay).

CREATE TABLE pharmacy_barcodes (
  code       TEXT PRIMARY KEY,               -- normalised (see packages/shared/src/barcode.ts normalizeCode)
  item_id    TEXT NOT NULL REFERENCES pharmacy_items(id),
  batch_id   TEXT REFERENCES pharmacy_batches(id), -- own labels point at one batch (and so one MRP / expiry)
  pack_units INTEGER NOT NULL DEFAULT 0,     -- units added per scan; 0 = the item's pack size (one strip)
  source     TEXT NOT NULL DEFAULT 'mfr',    -- mfr (printed by the company), own (our sticker)
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ph_barcodes_item ON pharmacy_barcodes(item_id);
CREATE UNIQUE INDEX idx_ph_barcodes_own_batch ON pharmacy_barcodes(batch_id) WHERE source = 'own';

-- Running number for our own barcodes.
INSERT OR IGNORE INTO counters (name, value) VALUES ('barcode_own', 0);

-- Phone-as-scanner: the computer opens a pairing, the phone sends each scan here,
-- the computer picks them up. Rows are short-lived (cleaned by the daily cron).
CREATE TABLE scan_pairs (
  id         TEXT PRIMARY KEY,               -- random, shown as a QR on the computer
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT,                           -- e.g. "Pharmacy counter"
  phone_seen_at TEXT,                        -- last time the phone sent anything
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE scan_relay (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  pair_id    TEXT NOT NULL REFERENCES scan_pairs(id) ON DELETE CASCADE,
  code       TEXT NOT NULL,                  -- raw text as scanned
  created_at TEXT NOT NULL
);
CREATE INDEX idx_scan_relay_pair ON scan_relay(pair_id, seq);

-- Physical stock count (stock-taking by scanning).
CREATE TABLE stock_counts (
  id          TEXT PRIMARY KEY,
  status      TEXT NOT NULL DEFAULT 'open',  -- open, applied, cancelled
  note        TEXT,
  lines       TEXT NOT NULL DEFAULT '[]',    -- JSON [{batchId, itemId, counted, system}]
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL,
  applied_by  TEXT REFERENCES users(id),
  applied_at  TEXT
);
