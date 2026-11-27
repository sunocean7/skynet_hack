# Тарифы SkyNet

Данные собраны по публичным страницам SkyNet. Дата среза **27.11.2026**. Каждый `tariff_id` обозначает отдельное предложение или территориальный вариант. Все цены в рублях, скорости в Мбит/с. [Каталог SkyNet](https://skynet.ru/internet/tarify/)

Начните с территории и типа жилья, затем сравните скорость и сумму к оплате. В колонках «30 дней», «90 дней», «180 дней» и «365 дней» указана полная стоимость каждого периода. Цена «от» показывает стоимость в пересчёте на месяц. Если встречается `null`, для этого поля нет подтверждённого значения.

## 1. Территории и тип объекта

| zone_id | Территория | Тип объекта | Какая линейка | Где проверить |
|---|---|---|---|---|
| spb-apartment | Санкт-Петербург, в том числе Выборгский район Санкт-Петербурга. Городская витрина также показана для ряда пригородных адресов | Квартира | T-серия и акции «Хочу СкайНэт». Для акций указана география Санкт-Петербурга | [Проверка дома и корпуса](https://skynet.ru/internet/podkluchenie/) |
| vyborg-apartment | Выборг и Выборгский район Ленинградской области | Квартира | M-серия | [Каталог Выборгского района](https://skynet.ru/vyborg/) |
| lo-private | Ленинградская область в зоне покрытия частного сектора | Частный дом | Кантри, Кантри Pro, Промо Кантри 250. Для Выборгского района смотрите местные условия в строках `vyborg-private` | [Карта частного сектора](https://skynet.ru/internet-v-chastnyj-dom/) · [Проверка адреса](https://skynet.ru/internet-v-chastnyj-dom/order/) |
| vyborg-private | Выборгский район Ленинградской области | Частный дом | Кантри 250 и местный вариант Кантри Pro 500. Условия промо проверяются по адресу | [Частный сектор](https://skynet.ru/internet-v-chastnyj-dom/) |

**Правило доступности.** На всех 170 страницах метро, районов и ЖК отображается один набор из шести карточек. Список предложений для квартиры зависит от дома, корпуса и технологии. В форме SkyNet список открывается после подтверждения телефона по SMS. Для проверки у оператора **+7 (812) 386-20-20**. [Адресный каталог и форма](https://skynet.ru/internet/podkluchenie/)

## 2. Тарифы домашнего интернета

**Поля и значения**

| Поле | Значение |
|---|---|
| `tariff_id` | Постоянный ключ строки. Одно название может встречаться в разных карточках или территориях |
| `zone_id` | Ключ территории и типа объекта из раздела 1 |
| Тип и статус | `standard` или `promo`. `published` — есть публичная карточка. `announced` — тариф заявлен, полная сетка и актуальная доступность требуют подтверждения |
| Скорость и технология | Опубликованная максимальная скорость. `Ethernet` или `PON`. При `null` технология для конкретного варианта не установлена |
| Оплата за 30, 90, 180, 365 дней | Полная сумма одного платежа за срок. Тарифные цены без стоимости подключения и оборудования |
| От, ₽/мес. | Минимум из карточки или официального анонса. При известной цене за 365 дней это опубликованная месячная цена для этой предоплаты |
| Промо, ₽/мес. и пополнение | Витринная месячная цена акции и требуемое пополнение счёта. Это два самостоятельных условия |
| Подключить до | Указанный в карточке крайний день подключения, формат `YYYY-MM-DD` |
| ТВ, Иви, внешний IP | `true` — включение подтверждено в опубликованном описании. `null` — отдельного подтверждения нет |
| Проверка доступности | `address_check` — проверить точный адрес. `promo_address_check` — новый абонент и ограниченный список адресов, дополнительные условия указаны в строке |
| `null` | Значение не опубликовано, осталось неподтверждённым или неприменимо к типу предложения. При расчётах считать отсутствующим значением |

### Санкт-Петербург — квартиры

| tariff_id | zone_id | Название | Тип | Статус | Скорость до, Мбит/с | Технология | 30 дней, ₽ | 90 дней, ₽ | 180 дней, ₽ | 365 дней, ₽ | От, ₽/мес. | Промо, ₽/мес. | Пополнение для активации, ₽ | Подключить до | ТВ | Иви | Внешний IP | Проверка доступности | Уточнения | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| spb-t100 | spb-apartment | T-100 | standard | published | 100 | Ethernet | 850 | 2400 | 4500 | 8400 | 700 | null | null | null | true | null | null | address_check | null | [SkyNet](https://skynet.ru/internet/tarify/tarif-internet-t-100-t-100-pro-t-250/) |
| spb-t100-pro | spb-apartment | T-100 Pro | standard | announced | 100 | Ethernet | null | null | null | null | 700 | null | null | null | true | null | true | address_check | Цена от 700 ₽/мес. из анонса. Срок для этой цены и отдельная сетка платежей не опубликованы. | [SkyNet](https://skynet.ru/o-kompanii/novosti/card/3879/) |
| spb-t250 | spb-apartment | T-250 | standard | published | 250 | PON | 850 | 2400 | 4500 | 8400 | 700 | null | null | null | true | null | null | address_check | null | [SkyNet](https://skynet.ru/internet/tarify/tarif-internet-t-100-t-100-pro-t-250/) |
| spb-t400 | spb-apartment | T-400 | standard | published | 400 | Ethernet | 1700 | 2850 | 5400 | 10200 | 850 | null | null | null | true | null | true | address_check | null | [SkyNet](https://skynet.ru/internet/tarify/tarif-internet-t-400-t-500/) |
| spb-t500 | spb-apartment | T-500 | standard | published | 500 | PON | 1700 | 2850 | 5400 | 10200 | 850 | null | null | null | true | null | true | address_check | null | [SkyNet](https://skynet.ru/internet/tarify/tarif-internet-t-400-t-500/) |
| spb-t800 | spb-apartment | T-800 | standard | published | 800 | Ethernet | 2000 | 3300 | 6300 | 12000 | 1000 | null | null | null | true | null | true | address_check | null | [SkyNet](https://skynet.ru/internet/tarify/tarif-internet-t-800-t-1000/) |
| spb-t1000 | spb-apartment | T-1000 | standard | published | 1000 | PON | 2000 | 3300 | 6300 | 12000 | 1000 | null | null | null | true | null | true | address_check | null | [SkyNet](https://skynet.ru/internet/tarify/tarif-internet-t-800-t-1000/) |
| spb-promo-100 | spb-apartment | Хочу СкайНэт 100 | promo | published | 100 | Ethernet | null | null | null | null | null | 325 | 1300 | 2026-11-30 | true | true | null | promo_address_check | 71 канал, в том числе 26 HD. Внешний IP указан на промовитрине. Карточка акции его не подтверждает. | [SkyNet](https://skynet.ru/internet/tarify/hochu-skynet-100/) |
| spb-promo-400 | spb-apartment | Хочу СкайНэт 400 | promo | published | 400 | Ethernet | null | null | null | null | null | 575 | 2300 | 2026-11-30 | true | true | true | promo_address_check | 71 канал, в том числе 26 HD. | [SkyNet](https://skynet.ru/internet/tarify/hochu-skynet-400/) |
| spb-promo-1000 | spb-apartment | Хочу СкайНэт 1000 | promo | published | 1000 | PON | null | null | null | null | null | 540 | 1800 | 2026-11-30 | true | true | true | promo_address_check | 70 каналов, в том числе 25 HD. | [SkyNet](https://skynet.ru/internet/tarify/hochu-skynet-1000/) |

### Выборг и Выборгский район Ленобласти — квартиры

| tariff_id | zone_id | Название | Тип | Статус | Скорость до, Мбит/с | Технология | 30 дней, ₽ | 90 дней, ₽ | 180 дней, ₽ | 365 дней, ₽ | От, ₽/мес. | Промо, ₽/мес. | Пополнение для активации, ₽ | Подключить до | ТВ | Иви | Внешний IP | Проверка доступности | Уточнения | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| vy-m50 | vyborg-apartment | М-50 | standard | published | 50 | null | 600 | 1650 | 3000 | 5400 | 450 | null | null | null | true | null | null | address_check | Карточка М-50/100. | [SkyNet](https://skynet.ru/vyborg/m-50-p-100/) |
| vy-m50-100 | vyborg-apartment | М-100 | standard | published | 100 | null | 600 | 1650 | 3000 | 5400 | 450 | null | null | null | true | null | null | address_check | Карточка М-50/100. В заголовке встречается обозначение Р-100. | [SkyNet](https://skynet.ru/vyborg/m-50-p-100/) |
| vy-m100-100 | vyborg-apartment | М-100 | standard | published | 100 | null | 700 | 1950 | 3600 | 6600 | 550 | null | null | null | true | null | true | address_check | Карточка М-100/200. Другая ценовая группа. | [SkyNet](https://skynet.ru/vyborg/m-100-p-200/) |
| vy-m100-200 | vyborg-apartment | М-200 | standard | published | 200 | null | 700 | 1950 | 3600 | 6600 | 550 | null | null | null | true | null | true | address_check | Карточка М-100/200. В заголовке встречается обозначение Р-200. | [SkyNet](https://skynet.ru/vyborg/m-100-p-200/) |
| vy-m400 | vyborg-apartment | М-400 | standard | published | 400 | null | 800 | 2250 | 4200 | 7800 | 650 | null | null | null | true | null | true | address_check | null | [SkyNet](https://skynet.ru/vyborg/m-400/) |

### Ленинградская область — частные дома

| tariff_id | zone_id | Название | Тип | Статус | Скорость до, Мбит/с | Технология | 30 дней, ₽ | 90 дней, ₽ | 180 дней, ₽ | 365 дней, ₽ | От, ₽/мес. | Промо, ₽/мес. | Пополнение для активации, ₽ | Подключить до | ТВ | Иви | Внешний IP | Проверка доступности | Уточнения | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lo-country-250 | lo-private | Кантри | standard | published | 250 | PON | 2800 | 4800 | 9000 | 16800 | 1400 | null | null | null | true | null | null | address_check | null | [SkyNet](https://skynet.ru/internet-v-chastnyj-dom/tarif-internet-country/) |
| lo-country-pro-600 | lo-private | Кантри Pro | standard | published | 600 | PON | 3800 | 6300 | 12000 | 22800 | 1900 | null | null | null | true | null | true | address_check | Для частного сектора Выборгского района опубликована отдельная скорость 500 Мбит/с. | [SkyNet](https://skynet.ru/internet-v-chastnyj-dom/tarif-internet-country-pro/) |
| lo-country-promo-250 | lo-private | Промо Кантри 250 | promo | published | 250 | null | null | null | null | null | null | 1050 | 5200 | 2026-11-30 | true | true | null | promo_address_check | Для подключения обязателен промокод. | [SkyNet](https://skynet.ru/internet-v-chastnyj-dom/tarif-internet-promo-country-250/) |

### Выборгский район Ленобласти — частные дома

| tariff_id | zone_id | Название | Тип | Статус | Скорость до, Мбит/с | Технология | 30 дней, ₽ | 90 дней, ₽ | 180 дней, ₽ | 365 дней, ₽ | От, ₽/мес. | Промо, ₽/мес. | Пополнение для активации, ₽ | Подключить до | ТВ | Иви | Внешний IP | Проверка доступности | Уточнения | Источник |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| vy-country-250 | vyborg-private | Кантри | standard | published | 250 | PON | 2800 | 4800 | 9000 | 16800 | 1400 | null | null | null | true | null | null | address_check | В карточке для Выборгского района отдельно указано подключение за 5000 ₽. | [SkyNet](https://skynet.ru/internet-v-chastnyj-dom/tarif-internet-country/) |
| vy-country-pro-500 | vyborg-private | Кантри Pro | standard | published | 500 | PON | 3800 | 6300 | 12000 | 22800 | 1900 | null | null | null | true | null | true | address_check | Карточка отдельно указывает местную скорость 500 Мбит/с и подключение за 5000 ₽. Платежи взяты из общей сетки тарифа. | [SkyNet](https://skynet.ru/internet-v-chastnyj-dom/tarif-internet-country-pro/) |

### Условия подключения и акций

| Область применения | Параметр | Значение | Источник |
|---|---|---|---|
| Санкт-Петербург, стандартная T-серия | Срок расчётного месяца | 30 календарных дней. Для T-400/T-500 и T-800/T-1000 скидка 50% относится к 365-дневной предоплате | [Анонс линейки](https://skynet.ru/o-kompanii/novosti/card/3879/) · [Карточка T-400/T-500](https://skynet.ru/internet/tarify/tarif-internet-t-400-t-500/) · [Карточка T-800/T-1000](https://skynet.ru/internet/tarify/tarif-internet-t-800-t-1000/) |
| Санкт-Петербург, стандартная T-серия | Расхождение цен | Для групп T-100/T-250, T-400/T-500 и T-800/T-1000 промовитрина показывала от 600, 750 и 900 ₽/мес. соответственно. В тарифных строках использованы цены из карточек и июльского анонса | [Промовитрина](https://skynet.ru/internet/promo-2/) · [Основной каталог](https://skynet.ru/internet/tarify/) |
| spb-promo-100, spb-promo-400, spb-promo-1000 | Совместимость акций | Не суммируются с другими акциями | [Карточки акций](https://skynet.ru/internet/tarify/) |
| Все четыре акции | Длительность промо, цена и тариф после промо, срок действия ТВ и кинотеатра | null. В ноябрьских карточках эти параметры не опубликованы | [Городские акции](https://skynet.ru/internet/tarify/) · [Промо Кантри 250](https://skynet.ru/internet-v-chastnyj-dom/tarif-internet-promo-country-250/) |
| vyborg-apartment | Технология и оборудование | Ethernet или PON определяются по адресу. Для PON карточки указывают аренду или покупку терминала | [Выборгская линейка](https://skynet.ru/vyborg/) · [Терминал](https://skynet.ru/internet/oborudovanie/ONU-Eltex-viborg/) |
| lo-private | Разовый платёж за подключение частного дома | 3000 ₽ при помесячной оплате, 1000 ₽ при сроке от 90 дней. Оплата тарифа отдельно | [Условия частного сектора](https://skynet.ru/internet-v-chastnyj-dom/) |
| vyborg-private | Разовый платёж за подключение частного дома | 5000 ₽. Оплата тарифа отдельно | [Условия частного сектора](https://skynet.ru/internet-v-chastnyj-dom/) |

Кантри 1300, Кантри 1500 и Кантри 1600 на 30 дней упомянуты в уведомлении о переводе действующих абонентов. Для текущего предложения по адресу действующие абоненты могут свериться с личным кабинетом. [Уведомление SkyNet](https://skynet.ru/o-kompanii/novosti/card/3881/) · [Личный кабинет](https://lk.sknt.ru/)

## 3. Примеры проверки домов

| Город | Улица | Дом | Корпус | Район или ЖК | Результат публичной формы | Подтверждённые тарифы |
|---|---|---:|---:|---|---|---|
| Санкт-Петербург | пр. Авиаконструкторов | 1 | 1 | Приморский район | Дом подключён | null |
| Санкт-Петербург | пр. Авиаконструкторов | 1 | 2 | Приморский район | Подключают только юридических лиц | Квартирные тарифы недоступны |
| Санкт-Петербург | Комендантский пр. | 58 | null | Приморский район | Дом подключён | null |
| Санкт-Петербург | ул. Плесецкая | 16 | null | ЖК «Чистое Небо» | Дом подключён | null |

Список предложений в трёх подключённых домах требует подтверждения телефона. [Форма SkyNet](https://skynet.ru/internet/podkluchenie/) · [Адрес ЖК у застройщика](https://setlgroup.ru/news/1810)

## 4. Дополнительные услуги

### ТВ и кино

| service_id | Название | Территория витрины | 30 дней, ₽ | 90 дней, ₽ | 180 дней, ₽ | 365 дней, ₽ | Состав | Источник |
|---|---|---|---:|---:|---:|---:|---|---|
| tv-media | Медиа | Санкт-Петербург | 250 | 690 | 1260 | 2280 | 70 каналов, в том числе 26 HD, и Иви. Для 365 дней карточка также указывает 187 ₽/мес. Перед оплатой нужно сверить сумму в личном кабинете | [SkyNet](https://skynet.ru/tv/pakety/tarif-media/) |
| tv-hd | ХочуТВ HD | Санкт-Петербург | 300 | null | null | null | 135 каналов, в том числе 72 HD, по списку в карточке. Базовый, Кино и Медиа без Иви | [SkyNet](https://skynet.ru/tv/pakety/tarif-hochutv-hd/) |

| service_id | Дополнительный пакет ТВ | ₽/мес. | Каналов в городской витрине | Каналов в витрине частного сектора и Выборгского района |
|---|---|---:|---:|---:|
| tv-base | Базовый | 150 | 56 | 63 |
| tv-cinema | Кино | 80 | 9 | 10 |
| tv-kids | Детский | 100 | 7 | 6 |
| tv-wild | Дикий | 99 | 2 | 2 |
| tv-cis | СНГ | 100 | 3 | 3 |
| tv-stream-hd | Стрим ТВ HD | 120 | 9 | 9 |
| tv-adult | Для взрослых | 149 | null | 6 |

[Городская витрина ТВ](https://skynet.ru/tv/pakety/) · [Витрина частного сектора и Выборгского района](https://skynet.ru/internet-v-chastnyj-dom/tv/pakety/)

### Домашняя телефония

| service_id | Тариф | ₽/мес. | Городские звонки | Мобильные звонки, ₽/мин | Номер и монтаж, ₽ | Источник |
|---|---|---:|---|---:|---:|---|
| phone-metered | Повременный | 250 | 0,54 ₽/мин | 2,56 | 3000 | [SkyNet](https://skynet.ru/telefoniya/) |
| phone-city | Городской | 500 | 1000 минут в месяц | 2,56 | 3000 | [SkyNet](https://skynet.ru/telefoniya/) |

Для заказа сайт указывает 3000 ₽ за номер и монтаж плюс пополнение на абонентскую плату не менее 500 ₽. [Условия телефонии](https://skynet.ru/telefoniya/)

### Подписки Kaspersky

| service_id | Подписка | Устройства | 30 дней, ₽ | 365 дней, ₽ |
|---|---|---:|---:|---:|
| kaspersky-plus-1 | Plus + Who Calls | 1 | 299 | 2749 |
| kaspersky-plus-3 | Plus + Who Calls | 3 | 319 | 3124 |
| kaspersky-safe-kids-1 | Safe Kids | 1 | 149 | 1399 |
| kaspersky-mobile-1 | Standard Mobile | 1 | 119 | null |
| kaspersky-mobile-3 | Standard Mobile | 3 | 179 | null |
| kaspersky-standard-3 | Standard | 3 | 299 | 2749 |
| kaspersky-who-calls-1 | Who Calls | 1 | 149 | null |

[Условия и цены подписок](https://skynet.ru/internet/antivirusnaya-zaschita/kaspersky/)

### Услуги для бизнеса

| service_id | Услуга | Скорость, Мбит/с | Цена, ₽ | Условия | Источник |
|---|---|---:|---:|---|---|
| business-internet | Интернет для бизнеса | null | null | Скорость и стоимость рассчитываются для конкретного объекта | [Интернет для бизнеса](https://skynet.ru/biznes/internet/) |

В каталоге для бизнеса также есть телефония, ТВ, видеонаблюдение, Wi‑Fi, VPN и услуги операторам. [Каталог для бизнеса](https://skynet.ru/biznes/)

## Приложение. Адресный каталог SkyNet

<details>
<summary>170 ссылок на страницы метро, районов и ЖК</summary>

| Тип | Карточки на странице | Объектов | Названия из каталога SkyNet |
|---|---|---:|---|
| Метро | Все шесть карточек | 28 | [Академическая](https://skynet.ru/internet/podkluchenie/metro/akademicheskaya/), [Беговая](https://skynet.ru/internet/podkluchenie/metro/begovaya/), [Бухарестская](https://skynet.ru/internet/podkluchenie/metro/buharestskaya/), [Гражданский проспект](https://skynet.ru/internet/podkluchenie/metro/grazhdanskij-prospek/), [Девяткино](https://skynet.ru/internet/podkluchenie/metro/devyatkino/), [Дунайская](https://skynet.ru/internet/podkluchenie/metro/dunajskaya/), [Комендантский проспект](https://skynet.ru/internet/podkluchenie/metro/komendantskij-prospek/), [Купчино](https://skynet.ru/internet/podkluchenie/metro/kupchino/), [Ленинский проспект](https://skynet.ru/internet/podkluchenie/metro/leninskij-prospek/), [Ломоносовская](https://skynet.ru/internet/podkluchenie/metro/lomonosovskaya/),  [Международная](https://skynet.ru/internet/podkluchenie/metro/mezhdunarodnaya/), [Московская](https://skynet.ru/internet/podkluchenie/metro/moskovskaya/), [Озерки](https://skynet.ru/internet/podkluchenie/metro/ozerki/), [Парк Победы](https://skynet.ru/internet/podkluchenie/metro/park-pobedy/), [Парнас](https://skynet.ru/internet/podkluchenie/metro/parnas/), [Пионерская](https://skynet.ru/internet/podkluchenie/metro/pionerskaya/), [Площадь Мужества](https://skynet.ru/internet/podkluchenie/metro/ploshchad-muzhestva/), [Политехническая](https://skynet.ru/internet/podkluchenie/metro/politekhnicheskaya/), [Приморская](https://skynet.ru/internet/podkluchenie/metro/primorskaya/), [Проспект Большевиков](https://skynet.ru/internet/podkluchenie/metro/prospekt-bolsheviko/), [Проспект Ветеранов](https://skynet.ru/internet/podkluchenie/metro/prospekt-veterano/), [Проспект Просвещения](https://skynet.ru/internet/podkluchenie/metro/prospekt-prosveshcheniya/), [Проспект Славы](https://skynet.ru/internet/podkluchenie/metro/prospekt-slavy/), [Старая Деревня](https://skynet.ru/internet/podkluchenie/metro/staraya-derevnya/), [Удельная](https://skynet.ru/internet/podkluchenie/metro/udelnaya/), [Улица Дыбенко](https://skynet.ru/internet/podkluchenie/metro/ulica-dybenko/), [Шушары](https://skynet.ru/internet/podkluchenie/metro/shushary/) ,[Электросила](https://skynet.ru/internet/podkluchenie/metro/ehlektrosila/)|
| Районы и зоны | Все шесть карточек | 24 | [Васька](https://skynet.ru/internet/podkluchenie/vaska/), [Выборгский](https://skynet.ru/internet/podkluchenie/viborgskiy/), [Девяткино](https://skynet.ru/internet/podkluchenie/devyatkino/), [Калининский](https://skynet.ru/internet/podkluchenie/kalininskiy/), [Кантри-BCI](https://skynet.ru/internet/podkluchenie/kantribci/), [Кантри-Восток](https://skynet.ru/internet/podkluchenie/kantrivostok/), [Кантри-Север](https://skynet.ru/internet/podkluchenie/kantrisever/), [Кантри-Фартел](https://skynet.ru/internet/podkluchenie/kantrifartel/), [Колпино](https://skynet.ru/internet/podkluchenie/kolpino/), [Лигово](https://skynet.ru/internet/podkluchenie/ligovo/), [Малая Охта](https://skynet.ru/internet/podkluchenie/malaya_ohta/), [Московский](https://skynet.ru/internet/podkluchenie/moskovskiy/), [Невский](https://skynet.ru/internet/podkluchenie/nevskiy/), [Парголово](https://skynet.ru/internet/podkluchenie/pargolovo/), [Пискарёвка](https://skynet.ru/internet/podkluchenie/piskaryovka/), [Приморский](https://skynet.ru/internet/podkluchenie/primorskiy/), [Пушкинский](https://skynet.ru/internet/podkluchenie/pushkinskiy/), [Рыбацкое](https://skynet.ru/internet/podkluchenie/ribackoe/), [Сестрорецк](https://skynet.ru/internet/podkluchenie/sestroreck/), [Удалённые подключения](https://skynet.ru/internet/podkluchenie/udalyonnie_podklyucheniya/), [Фрунзенский](https://skynet.ru/internet/podkluchenie/frunzenskiy/), [Центральные](https://skynet.ru/internet/podkluchenie/centralnie/), [Шушары](https://skynet.ru/internet/podkluchenie/shushari/), [Юго-Запад](https://skynet.ru/internet/podkluchenie/yugozapad/) |
| ЖК | Все шесть карточек (1/6) | 20 | [GRAND VIEW](https://skynet.ru/internet/podkluchenie/zhk/grand-view/), [GreenЛандия](https://skynet.ru/internet/podkluchenie/zhk/greenlandiya/), [New Time](https://skynet.ru/internet/podkluchenie/zhk/ew-time/), [PULSE на набережной](https://skynet.ru/internet/podkluchenie/zhk/pulse-na-naberezhnoj/), [Svetlana Park](https://skynet.ru/internet/podkluchenie/zhk/svetlana-park/), [Terra](https://skynet.ru/internet/podkluchenie/zhk/erra/), [Ultra City](https://skynet.ru/internet/podkluchenie/zhk/ultra-city/), [UP Московский](https://skynet.ru/internet/podkluchenie/zhk/up-moskovskij/), [VIVA](https://skynet.ru/internet/podkluchenie/zhk/iva/), [YOU ПИТЕР](https://skynet.ru/internet/podkluchenie/zhk/you-pite/), [Автограф в Центре](https://skynet.ru/internet/podkluchenie/zhk/avtograf-v-centre/), [Академ Парк](https://skynet.ru/internet/podkluchenie/zhk/akadem-park/), [Александр Невский](https://skynet.ru/internet/podkluchenie/zhk/aleksandr-nevskij/), [Александрия](https://skynet.ru/internet/podkluchenie/zhk/aleksandriya/), [Алексеевский квартал](https://skynet.ru/internet/podkluchenie/zhk/alekseevskij-kvartal/), [Алфавит](https://skynet.ru/internet/podkluchenie/zhk/alfavi/), [Байрон](https://skynet.ru/internet/podkluchenie/zhk/bajro/), [Бумеранг](https://skynet.ru/internet/podkluchenie/zhk/bumerang/), [Валдай](https://skynet.ru/internet/podkluchenie/zhk/aldaj/), [Вена](https://skynet.ru/internet/podkluchenie/zhk/ena/) |
| ЖК | Все шесть карточек (2/6) | 20 | [Вернисаж](https://skynet.ru/internet/podkluchenie/zhk/ernisazh/), [Весна](https://skynet.ru/internet/podkluchenie/zhk/esna/), [Весна 3](https://skynet.ru/internet/podkluchenie/zhk/esna-3/), [Времена Года](https://skynet.ru/internet/podkluchenie/zhk/emena-goda/), [Галактика](https://skynet.ru/internet/podkluchenie/zhk/galaktika/), [Галактика PRO](https://skynet.ru/internet/podkluchenie/zhk/galaktika-pro/), [Галант](https://skynet.ru/internet/podkluchenie/zhk/gala/), [Город мастеров](https://skynet.ru/internet/podkluchenie/zhk/gorod-mastero/), [Граф Орлов](https://skynet.ru/internet/podkluchenie/zhk/graf-orlo/), [Грин Сити](https://skynet.ru/internet/podkluchenie/zhk/grin-siti/), [Дом на Блюхера](https://skynet.ru/internet/podkluchenie/zhk/dom-na-blyuhera/), [Дом на Львовской](https://skynet.ru/internet/podkluchenie/zhk/dom-na-lvovskoj/), [Дом на Обручевых](https://skynet.ru/internet/podkluchenie/zhk/dom-na-obruchevyh/), [Дом с курантами](https://skynet.ru/internet/podkluchenie/zhk/dom-s-kurantami/), [Дудергофская линия 3](https://skynet.ru/internet/podkluchenie/zhk/dudergofskaya-liniya-3/), [Европа Сити](https://skynet.ru/internet/podkluchenie/zhk/evropa-siti/), [Европейский](https://skynet.ru/internet/podkluchenie/zhk/evropejskij/), [Живи в Рыбацком](https://skynet.ru/internet/podkluchenie/zhk/zhivi-v-rybackom/), [Живой ручей](https://skynet.ru/internet/podkluchenie/zhk/zhivoj-ruchej/), [Забугорье](https://skynet.ru/internet/podkluchenie/zhk/zabugore/) |
| ЖК | Все шесть карточек (3/6) | 20 | [Заповедный парк](https://skynet.ru/internet/podkluchenie/zhk/zapovednyj-park/), [Заречная](https://skynet.ru/internet/podkluchenie/zhk/zarechnaya/), [Зелёный квартал на Пулковских высотах](https://skynet.ru/internet/podkluchenie/zhk/zelyonyj-kvartal-na-pulkovskih-vysotah/), [Золотая гавань](https://skynet.ru/internet/podkluchenie/zhk/zolotaya-gava/), [Ижора-парк](https://skynet.ru/internet/podkluchenie/zhk/izhora-park/), [Империал](https://skynet.ru/internet/podkluchenie/zhk/imperial/), [Калейдоскоп](https://skynet.ru/internet/podkluchenie/zhk/kalejdoskop/), [Каменка](https://skynet.ru/internet/podkluchenie/zhk/kamenka/), [Кирилл и Дарья](https://skynet.ru/internet/podkluchenie/zhk/kirill-i-darya/), [Классика](https://skynet.ru/internet/podkluchenie/zhk/klassika/), [Коллонтай 2](https://skynet.ru/internet/podkluchenie/zhk/kollontaj-2/), [Космос](https://skynet.ru/internet/podkluchenie/zhk/kosmos/), [Краски лета](https://skynet.ru/internet/podkluchenie/zhk/kraski-leta/), [Кудрово](https://skynet.ru/internet/podkluchenie/zhk/kudrovo/), [Ландыши](https://skynet.ru/internet/podkluchenie/zhk/landyshi/), [Ласточка](https://skynet.ru/internet/podkluchenie/zhk/lastochka/), [Лондон](https://skynet.ru/internet/podkluchenie/zhk/londo/), [Маршал](https://skynet.ru/internet/podkluchenie/zhk/marshal/), [Мой город](https://skynet.ru/internet/podkluchenie/zhk/moj-gorod/), [Мой мир](https://skynet.ru/internet/podkluchenie/zhk/moj-mi/) |
| ЖК | Все шесть карточек (4/6) | 20 | [Мурино](https://skynet.ru/internet/podkluchenie/zhk/murino/), [Наутилус](https://skynet.ru/internet/podkluchenie/zhk/autilus/), [Невские паруса](https://skynet.ru/internet/podkluchenie/zhk/evskie-parusa/), [Новая Каменка](https://skynet.ru/internet/podkluchenie/zhk/ovaya-kamenka/), [Новая Охта](https://skynet.ru/internet/podkluchenie/zhk/ovaya-ohta/), [Новое Мурино](https://skynet.ru/internet/podkluchenie/zhk/ovoe-murino/), [Новый Лесснер](https://skynet.ru/internet/podkluchenie/zhk/ovyj-lessne/), [Нордика](https://skynet.ru/internet/podkluchenie/zhk/ordika/), [Огни Залива](https://skynet.ru/internet/podkluchenie/zhk/ogni-zaliva/), [Орбита](https://skynet.ru/internet/podkluchenie/zhk/orbita/), [Осень](https://skynet.ru/internet/podkluchenie/zhk/ose/), [Охта-модерн](https://skynet.ru/internet/podkluchenie/zhk/ohta-mode/), [Палацио](https://skynet.ru/internet/podkluchenie/zhk/palacio/), [Панорама парк Сосновка](https://skynet.ru/internet/podkluchenie/zhk/panorama-park-sosnovka/), [Парголово](https://skynet.ru/internet/podkluchenie/zhk/pargolovo/), [ПаркЛэнд](https://skynet.ru/internet/podkluchenie/zhk/parklehnd/), [Паркола](https://skynet.ru/internet/podkluchenie/zhk/parkola/), [Паруса](https://skynet.ru/internet/podkluchenie/zhk/parusa/), [Перемена](https://skynet.ru/internet/podkluchenie/zhk/peremena/), [Питер](https://skynet.ru/internet/podkluchenie/zhk/pite/) |
| ЖК | Все шесть карточек (5/6) | 20 | [Полевая](https://skynet.ru/internet/podkluchenie/zhk/polevaya/), [Полководец](https://skynet.ru/internet/podkluchenie/zhk/polkovodec/), [Полюстрово Парк](https://skynet.ru/internet/podkluchenie/zhk/polyustrovo-park/), [Премьер-палас](https://skynet.ru/internet/podkluchenie/zhk/premer-palas/), [Приневский](https://skynet.ru/internet/podkluchenie/zhk/prinevskij/), [Прогресс](https://skynet.ru/internet/podkluchenie/zhk/progress/), [Рио](https://skynet.ru/internet/podkluchenie/zhk/io/), [Ручьи](https://skynet.ru/internet/podkluchenie/zhk/uchi/), [Северная долина](https://skynet.ru/internet/podkluchenie/zhk/severnaya-dolina/), [Северные Высоты](https://skynet.ru/internet/podkluchenie/zhk/severnye-vysoty/), [Северный](https://skynet.ru/internet/podkluchenie/zhk/severnyj/), [Славянка](https://skynet.ru/internet/podkluchenie/zhk/slavyanka/), [Современник](https://skynet.ru/internet/podkluchenie/zhk/sovremennik/), [Солнечный](https://skynet.ru/internet/podkluchenie/zhk/solnechnyj/), [Солнечный город](https://skynet.ru/internet/podkluchenie/zhk/solnechnyj-gorod/), [София](https://skynet.ru/internet/podkluchenie/zhk/sofiya/), [Стрижи в Невском 2](https://skynet.ru/internet/podkluchenie/zhk/strizhi-v-nevskom-2/), [Три Апельсина](https://skynet.ru/internet/podkluchenie/zhk/i-apelsina/), [Тридевяткино](https://skynet.ru/internet/podkluchenie/zhk/idevyatkino/), [Триумф Парк](https://skynet.ru/internet/podkluchenie/zhk/iumf-park/) |
| ЖК | Все шесть карточек (6/6) | 18 | [Цвета радуги](https://skynet.ru/internet/podkluchenie/zhk/cveta-radugi/), [Цветной город](https://skynet.ru/internet/podkluchenie/zhk/cvetnoj-gorod/), [ЦДС Елизаровский](https://skynet.ru/internet/podkluchenie/zhk/cds-elizarovskij/), [ЦДС Полюстрово](https://skynet.ru/internet/podkluchenie/zhk/cds-polyustrovo/), [Цивилизация](https://skynet.ru/internet/podkluchenie/zhk/civilizaciya/), [Цивилизация на Неве](https://skynet.ru/internet/podkluchenie/zhk/civilizaciya-na-neve/), [Чистое Небо](https://skynet.ru/internet/podkluchenie/zhk/chistoe-nebo/), [Чистый ручей](https://skynet.ru/internet/podkluchenie/zhk/chistyj-ruchej/), [Шереметьевский дворец](https://skynet.ru/internet/podkluchenie/zhk/sheremetevskij-dvorec/), [Шуваловский](https://skynet.ru/internet/podkluchenie/zhk/shuvalovskij/), [Шушары](https://skynet.ru/internet/podkluchenie/zhk/shushary/), [Юбилейный квартал](https://skynet.ru/internet/podkluchenie/zhk/yubilejnyj-kvartal/), [Ювента](https://skynet.ru/internet/podkluchenie/zhk/yuventa/), [Южный](https://skynet.ru/internet/podkluchenie/zhk/yuzhnyj/), [Юность](https://skynet.ru/internet/podkluchenie/zhk/yunos/), [Юнтолово](https://skynet.ru/internet/podkluchenie/zhk/yuntolovo/), [Юнтоловский](https://skynet.ru/internet/podkluchenie/zhk/yuntolovskij/), [Я-романтик](https://skynet.ru/internet/podkluchenie/zhk/ya-romantik/) |

</details>
