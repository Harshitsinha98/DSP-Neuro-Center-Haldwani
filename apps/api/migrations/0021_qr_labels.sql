-- QR labels for Daksh Medical Store, the simple way the owner asked for:
-- import medicine names → each medicine gets a STRIP code and a BOX code at once →
-- print the QR stickers → scan them with a phone camera (or a 2D scanner).
--
-- * pharmacy_items.box_strips: strips (packs) in one box; for syrups / tubes "box" is a
--   pack of N bottles / tubes. A BOX scan adds pack_size × box_strips units.
-- * pharmacy_barcodes.pack_kind: 'strip' or 'box' for our own codes; NULL for company
--   barcodes. Own codes from 0020 keep pack_kind NULL and are read as strip codes.
-- * Own codes: one per medicine (batch_id NULL, printed without batch) and one per batch
--   (printed with Exp / batch), each for strip and for box. The unique index makes
--   creating them race-safe (two people opening labels at once get the same codes).

ALTER TABLE pharmacy_items ADD COLUMN box_strips INTEGER NOT NULL DEFAULT 10;
ALTER TABLE pharmacy_barcodes ADD COLUMN pack_kind TEXT;

DROP INDEX IF EXISTS idx_ph_barcodes_own_batch;
-- NULL pack_kind (old own codes) counts as 'strip', so a batch never gets a second strip code.
CREATE UNIQUE INDEX idx_ph_barcodes_own_kind ON pharmacy_barcodes(item_id, COALESCE(batch_id, ''), COALESCE(pack_kind, 'strip')) WHERE source = 'own';
