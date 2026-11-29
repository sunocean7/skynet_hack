-- A checkout reads several tables before saving the customer's accepted quote.
-- Fence the receipt insert against any publication during those reads.
CREATE TABLE checkout_catalog_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL
);
INSERT INTO checkout_catalog_revision (id, revision) VALUES (1, 0);

CREATE TRIGGER checkout_addresses_insert AFTER INSERT ON addresses
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_addresses_update AFTER UPDATE ON addresses
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_addresses_delete AFTER DELETE ON addresses
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_zones_insert AFTER INSERT ON zones
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_zones_update AFTER UPDATE ON zones
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_zones_delete AFTER DELETE ON zones
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_tariffs_insert AFTER INSERT ON tariffs
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_tariffs_update AFTER UPDATE ON tariffs
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_tariffs_delete AFTER DELETE ON tariffs
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_routers_insert AFTER INSERT ON routers
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_routers_update AFTER UPDATE ON routers
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER checkout_routers_delete AFTER DELETE ON routers
BEGIN
  UPDATE checkout_catalog_revision SET revision=revision+1 WHERE id=1;
END;
