import { topicSignals } from "./topics.ts";

export interface Utterance {
  statements: string;
  enquiry: string;
}

// Keep the scope through lists and subordinate clauses. A new sentence or an
// explicit change of speaker can introduce facts about the customer again.
const startsEnquiry = /^(?:(?:а|и|но|тогда)\s+)*(?:как(?:ая|ие|ой|ое|ую|их)?|куда|где|когда|почему|зачем|сколько|чем|что|кто|если|допустим|предположим|например|гипотетически|представим|можно ли|сравни(?:ть|те)?|расскажи(?:те)?|подскажи(?:те)?|покажи(?:те)?|объясни(?:те)?|хочу (?:узнать|сравнить)|интересует вопрос)(?=$|[\s,?!:])/u;
const questionParticle = /(?<!то )(?<=\s)ли(?=$|[\s,?!])/u;
const polarQuestion = /^(?:а )?(?:можно|хватит|потянет|подойдет|будет ли|стоит ли|получится)(?=\s)/u;
const otherSubject = /(?:^|\s)(?:(?:у|для)\s+(?:(?:моего|моей|моих|нашего|нашей|наших)\s+)?(?:него|нее|них|друга|друзей|подруг[а-я]*|коллег[а-я]*|сосед[а-я]*|знаком[а-я]*|родител[а-я]*|клиент[а-я]*)|сосед[а-я]*|знакомый|знакомая|друг|друзья|подруга|коллега|коллеги|конкурент[а-я]*|они|он|она)(?=$|[\s,.:!?])/u;
const backToCustomer = /^(?:(?:а|но|зато)\s+)(?:я|мы|у (?:меня|нас)|мне|нам|мой|наш)(?=$|\s)/u;

/** Extract only the customer's assertions, retaining the enquiry for a read-only answer. */
export function interpretUtterance(text: string): Utterance {
  const statements: string[] = [], enquiries: string[] = [];
  for (const sentence of text.split(/(?<=[?!;])\s*|(?<=\.)\s+(?!\d)/u)) {
    // A comma can delimit an address or a workload list. Keep its contents in
    // the same scope until a question, a condition, or a changed subject appears.
    const parts = sentence.split(/,\s*(?!\d)|\s+(?=(?:а|но|зато)\s)|(?<!(?:^|\s)а)\s+(?=если\s)/u).map(s => s.trim()).filter(Boolean);
    const last = parts.at(-1);
    const interrogative = last?.endsWith("?");
    const opensEnquiry = (clause: string) => startsEnquiry.test(clause) || questionParticle.test(clause) || (interrogative && polarQuestion.test(clause));
    let enquiry = !!interrogative && !parts.some(opensEnquiry);
    const assertionsHere: string[] = [], questionsHere: string[] = [];
    for (const clause of parts) {
      if (opensEnquiry(clause)) enquiry = true;
      else if (!clause.endsWith("?") && backToCustomer.test(clause)) enquiry = false;
      else if (otherSubject.test(clause)) enquiry = true;
      (enquiry ? questionsHere : assertionsHere).push(clause);
    }
    if (assertionsHere.length) statements.push(assertionsHere.join(", "));
    if (questionsHere.length) enquiries.push(questionsHere.join(", "));
  }
  return { statements: statements.join(" "), enquiry: enquiries.join(" ") };
}

/** Keep related sentences together unless each is a separate, explicitly informational question. */
export function consultationQuestions(text: string): string[] {
  let questions = text.trim().match(/[^?]+\?/gu)?.map(part => part.trim()) ?? [];
  if (questions.length === 1) {
    const clauses = questions[0].slice(0, -1).split(/(?:,\s*(?:(?:а|и)\s+)?|\s+(?:а|и)\s+)(?=(?:сколько|как(?:ая|ие|ой)?|что|когда|где|можно ли)\s)/u);
    const topics = clauses.map(clause => topicSignals(clause));
    if (clauses.length < 2 || clauses.length > 3 || topics.some(group => !group.length) ||
        clauses.slice(1).some(clause => /(?:^|\s)(?:это|его|ее|они|них|нему|того|этого|этом|решения|устранения)(?=$|[\s.!?])/u.test(clause)) ||
        topics.some((group, i) => group.some(topic => topics.some((other, j) => j !== i && other.includes(topic))))) return [];
    questions = clauses.map(clause => clause.trim() + "?");
  }
  if (questions.length < 2 || questions.length > 3 || !text.trim().endsWith("?")) return [];
  // Several question marks are common in short chat messages and describe just one turn.
  // A statement before the first question can supply a new address or an instruction.
  if (questions.some(part => part.length < 5 || /[.!;]\s+(?=\p{L})/u.test(part) ||
      interpretUtterance(part).statements || /(?:^|\s)(?:беру|откажусь|подключите|переключите|оформите|отправьте|добавьте|удалите|отмените|сбросьте|замените)(?=\s|[?.!])/u.test(part))) return [];
  return questions;
}
