-- Two published mesh offers supplement the WR3000 technical reference.
INSERT INTO rag_chunks
  (id, kind, snapshot_date, text, data_json, source_path, headings_json, line_start, line_end)
VALUES
  ('PRODUCT_PEOPLE.md::product_id:cudy-m3000', 'table_row', '2026-11-27',
   'Cudy M3000 (1-Pack). 4 500 ₽. Один узел Mesh Wi-Fi 6 AX3000. Один WAN 2,5 Гбит/с, один LAN 1 Гбит/с и пять внутренних антенн.',
   '{"product_id":"cudy-m3000","Модель":"Cudy M3000 (1-Pack)","Цена покупки, ₽":4500,"WAN, Мбит/с":2500,"Максимум LAN, Мбит/с":1000,"Антенны":"5 внутренних"}',
   'PRODUCT_PEOPLE.md', '["Роутер SkyNet — Cudy WR3000","Другие устройства из каталога SkyNet"]', 64, 64),
  ('PRODUCT_PEOPLE.md::product_id:tp-link-deco-m4-3', 'table_row', '2026-11-27',
   'TP-Link Deco M4, комплект из трёх узлов. 16 000 ₽. Mesh Wi-Fi 5 с гигабитными портами. SkyNet рекомендует проводное соединение узлов.',
   '{"product_id":"tp-link-deco-m4-3","Модель":"TP-Link Deco M4 (3-Pack)","Цена покупки, ₽":16000,"WAN, Мбит/с":1000,"Максимум LAN, Мбит/с":1000}',
   'PRODUCT_PEOPLE.md', '["Роутер SkyNet — Cudy WR3000","Другие устройства из каталога SkyNet"]', 65, 65)
ON CONFLICT(id) DO NOTHING;
