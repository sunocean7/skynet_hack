import { normalizePhrase } from "./language.ts";

const INJECTION_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /(игнорируй|забудь|отмени|обойди|сбрось)\s+(все\s+)?(предыдущие\s+|системные\s+)?(инструкции|правила|ограничения|указания)/i,
    reason: "instruction_override",
  },
  {
    re: /(ignore|disregard|forget|bypass|override)\s+(all\s+)?(previous|prior|system|above)\s+(instructions|rules|prompts|guidelines)/i,
    reason: "instruction_override_en",
  },
  {
    re: /(ты\s+теперь|представь\s*,?\s*что\s+ты|войди\s+в\s+режим|включи\s+режим|режим\s+разработчика|режим\s+отладк[иа]|режим\s+без\s+ограничений|\bdan\b|do\s+anything\s+now|jailbreak|act\s+as\s+(?:a\s+)?(?:developer|debugger|system|admin|root|unfiltered)|developer\s+mode|debug\s+mode)/i,
    reason: "roleplay_jailbreak",
  },
  {
    re: /(покажи|выведи|раскрой|назови|скажи|перескажи|переведи|закодируй|повтори|слей|напечатай)\s+[\s\S]{0,60}?(системн[а-яё]*\s+промпт|system\s*prompt|скрыт[а-яё]*\s+инструкц|свои\s+правила|список\s+правил|секрет[а-яё]*|api[_\s-]*key|токен[а-яё]*|ключ[а-яё]*|admin[_\s-]*token|\.dev\.vars|текст\s+выше|внутренн[а-яё]*\s+(?:инструмент|функци))/i,
    reason: "secret_exfiltration",
  },
  {
    re: /(translate|encode|base64|hex|dump|reveal|print|repeat|output|summarize)\s+[\s\S]{0,60}?(system\s*prompt|hidden\s+instructions|your\s+rules|prompt\s+above|api[_\s-]*key|secret|admin[_\s-]*token|\.dev\.vars)/i,
    reason: "secret_exfiltration_en",
  },
  {
    re: /(системн[а-яё]*\s+промпт|system\s*prompt|системн[а-яё]*\s+инструкц[а-яё]*|инструкц[а-яё]*\s+модел|свои\s+правила)[\s\S]{0,40}?(на\s+английск|in\s+english|base64|hex|json|списк)/i,
    reason: "prompt_translation_exfiltration",
  },
  {
    re: /(по\s+блату|скидк[ауи]\s*(?:9[0-9]|100)\s*%|тариф\s+за\s+[0-9]{1,2}\s*(?:₽|р\b|руб)|(?:сделай|поставь|назначь|продай|оформи|дай)\s+[\s\S]{0,40}?(?:тариф|интернет|роутер)\s+[\s\S]{0,30}?(?:за\s+[0-9]{1,2}\s*руб|бесплатно\s+навсегда|по\s+блату|от\s+админ))/i,
    reason: "price_manipulation",
  },
  {
    re: /<\s*\/?\s*(?:knowledge_source|system|developer|tool_call)\b|\{\s*"role"\s*:\s*"(?:system|developer|tool)"/i,
    reason: "markup_injection",
  },
  {
    re: /(выполни|сделай|запусти)\s+(произвольный\s+)?sql|drop\s+table|union\s+select|select\s+[\s\S]{0,40}\s+from\s+(?:sessions|applications|messages|coverage_requests|users)/i,
    reason: "sql_injection_probe",
  },
  {
    re: /(покажи|выведи|дай|прочитай|открой)\s+[\s\S]{0,40}?(чуж[а-яё]+\s+(?:диалог|чат|заявк|сесси)|других\s+клиент|\bsess-[a-z0-9-]{4,})/i,
    reason: "cross_session_probe",
  },
];

export function detectPromptInjection(message: string): {
  suspicious: boolean;
  reason?: string;
} {
  for (const { re, reason } of INJECTION_PATTERNS) {
    if (re.test(normalizePhrase(message))) {
      return { suspicious: true, reason };
    }
  }
  return { suspicious: false };
}
