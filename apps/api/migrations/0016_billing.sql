-- Billing audit fixes (agent B): which bill or pharmacy sale used a QR payment,
-- so a cancelled bill can hand its QR payment back for the re-bill and the
-- UPI / card check report can show where each payment went.
ALTER TABLE collect_requests ADD COLUMN used_by TEXT;   -- bills.id or pharmacy_sales.id
CREATE INDEX idx_collect_used_by ON collect_requests(used_by);
CREATE INDEX idx_collect_created ON collect_requests(created_at);

-- Reports look up cancellations by the day they happened.
CREATE INDEX idx_bills_cancelled_at ON bills(cancelled_at) WHERE cancelled_at IS NOT NULL;
