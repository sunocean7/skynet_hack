-- Isolated, synthetic house for the SkyNet demo. Coverage is a demo fixture.
INSERT INTO addresses (
  id, region, locality, municipal_area, street, house, building,
  property_type, technology, coverage_status, promo_eligibility, zone_id, normalized_key
)
VALUES (
  'film-lipovye-allei-10', 'Санкт-Петербург', 'Санкт-Петербург', NULL,
  'улица Липовых Аллей', '10', NULL, 'apartment', 'Ethernet',
  'demo_confirmed', 'demo_ineligible', 'spb-apartment',
  'санкт-петербург|санкт-петербург|улица липовых аллей|10|'
)
ON CONFLICT(id) DO NOTHING;
