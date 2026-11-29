import type { IntentHint, Topic } from "./topics.ts";

// Public consultation intents. Match locally so free-form Russian, misspellings and
// addresses never have to be uploaded for semantic routing. The model may choose
// between the retrieved intents, but these intents cannot change an order.
const examples: Record<Topic, string[]> = {
  coverage: ["где работает ваша сеть зона обслуживания", "подключен ли наш дом по адресу", "есть линия в нашем поселке", "можно провести связь по нашей улице"],
  plans: ["какой интернет подойдет для дома", "разница между пакетами какая скорость нужна", "выбрать оптимальный вариант для семьи", "много качаю нужен быстрый интернет"],
  price: ["сколько платить за домашний интернет", "можно дешевле какая абонентская плата", "чем выгодна оплата вперед", "во сколько обходится связь за месяц"],
  promotion: ["сколько будет после окончания скидки", "льготная цена для новых абонентов", "первое пополнение на акции", "есть специальное предложение"],
  equipment: ["пропадает сигнал в соседней комнате", "куда поставить коробку с антеннами", "как понять подойдет ли мой маршрутизатор", "скорость беспроводной связи падает за стеной", "сколько даст по проводу старое оборудование"],
  ont: ["оптика входит прямо в квартиру", "во что воткнуть оптический кабель", "что такое терминал gpon", "понадобится преобразователь для оптоволокна"],
  tv: ["есть телевидение онлайн кинотеатры", "хочу каналы и фильмы по подписке", "можно смотреть иви", "пакет телеканалов для всей семьи"],
  operator: ["как связаться с живым консультантом", "хочу поговорить со специалистом", "дайте человека а не робота", "как дозвониться в офис"],
  visit: ["когда сможет приехать мастер подключать", "кто согласует время визита монтажника", "как выбрать дату установки", "можно в выходные договориться о приезде техника"],
  receipt: ["как узнать статус отправленного обращения", "куда делась моя заявка", "мое обращение уже записано", "какой номер заказа на подключение"],
  subscriber: ["посмотреть остаток на личном счете", "как узнать задолженность по договору", "не могу войти в личный кабинет", "уже подключен проверить баланс"],
};

const stop = new Set("а в вам вас вашем вы да для его есть и из или к как какие какой каком ли мне могу мой мы на о от по под пожалуйста при про с со у что это я".split(" "));

function terms(sentence: string): Set<string> {
  const features = new Set<string>();
  for (const word of sentence.toLowerCase().replace(/ё/g, "е").match(/[а-яa-z]+/g) ?? []) {
    if (word.length < 3 || stop.has(word)) continue;
    features.add(word);
    const padded = "^" + word + "$";
    for (let i = 0; i + 3 <= padded.length; i++) features.add(":" + padded.slice(i, i + 3));
  }
  return features;
}

const corpus = (Object.keys(examples) as Topic[]).flatMap(topic =>
  examples[topic].map(sentence => ({ topic, features: terms(sentence) })));
const weights = new Map<string, number>();
for (const { features } of corpus) {
  for (const feature of features) weights.set(feature, (weights.get(feature) ?? 0) + 1);
}
for (const [feature, frequency] of weights)
  weights.set(feature, Math.log(1 + corpus.length / frequency) * (feature.startsWith(":") ? 1 : 2));

function length(features: Set<string>): number {
  let total = 0;
  for (const feature of features) total += (weights.get(feature) ?? 3) ** 2;
  return Math.sqrt(total);
}
const norms = corpus.map(doc => length(doc.features));

/** Return plausible consultation topics only. A weak match leaves the clarification path open. */
export function relatedTopics(text: string): Topic[] {
  const query = terms(text);
  const norm = length(query);
  if (!norm) return [];
  const best = new Map<Topic, number>();
  for (const [i, { topic, features }] of corpus.entries()) {
    let overlap = 0;
    for (const f of query) if (features.has(f)) overlap += (weights.get(f) ?? 0) ** 2;
    const similarity = overlap / (norm * norms[i]);
    best.set(topic, Math.max(best.get(topic) ?? 0, similarity));
  }
  const ranked = [...best].sort((a, b) => b[1] - a[1]);
  if (ranked[0][1] < 0.24) return [];
  return ranked.filter(([, score]) => score >= Math.max(0.2, ranked[0][1] * 0.65)).slice(0, 3).map(([topic]) => topic);
}

// On a provider outage, a specific customer concern takes precedence over
// generic words such as "стоимость" that occur in several kinds of question.
const concernByHint: Partial<Record<IntentHint, Topic>> = {
  status_question: "receipt", existing_account: "subscriber", scheduling: "visit",
  after_promotion: "promotion", slow_connection: "equipment",
  lower_cost: "price", premium_cost: "price", new_equipment: "equipment",
};

export function localTopic(text: string, candidates: Topic[], hints: IntentHint[]): Topic {
  for (const [hint, topic] of Object.entries(concernByHint)) {
    if (hints.includes(hint as IntentHint) && candidates.includes(topic)) return topic;
  }
  return relatedTopics(text).find(topic => candidates.includes(topic)) ?? candidates[0];
}
