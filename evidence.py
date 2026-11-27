"""Check whether a retrieved sentence addresses the attribute the visitor asked about."""

from collections import Counter
import math
import re


# One vocabulary is applied symmetrically to questions and source sentences.
# Only an attribute present in the retrieved document can influence its answer.
ATTRIBUTE_PATTERNS = {
    "placement": r"размест|располож|постав|установ|повес|повыше|на полк|высот|на открытом месте|центру квартир|части квартир",
    "obstacle": r"препятств|шкаф|метал|глуш|ослаб|бетон|преград|помех",
    "far": r"дальн|удаленн|соседн|сквозь стен|через стен|за стен",
    "near": r"рядом|возле|вблизи|близко|вплотную",
    "product": r"модел|названи|маркировк|обозначени",
    "label": r"наклейк|этикетк|шильдик",
    "packaging": r"упаковк|заводск.{0,8}коробк",
    "rate": r"скорост|мбит|мегабит",
    "measure": r"измер|замер|спидтест|speedtest|тест скорост|провер.{0,6} скорост",
    "compare": r"сравн|сопостав|с чем свер|с чем соотне",
    "ethernet": r"\bethernet\b|проводн|кабел",
    "network_card": r"адаптер|сетев.{0,4} карт",
    "weakest": r"узк.{0,4} мест|огранич|упира|медленн.{0,12} (?:звен|участ)",
}
ATTRIBUTES = {name: re.compile(expression) for name, expression in ATTRIBUTE_PATTERNS.items()}
INSTRUCTION = re.compile(r"\b(?:разместите|проверьте|посмотрите|сравните|попробуйте|подключите|выполните)\b")
ACTION_QUERY = re.compile(r"\b(?:куда|где|как|с чем|как[иеуюо]+|что (?:сделать|попробовать))\b")
CAUSE_QUERY = re.compile(r"\b(?:почему|из-за чего|может ли|такое бывает|мешает ли|влияет ли)\b")


def attributes(text):
    lowered = text.casefold().replace("ё", "е")
    return {tag for tag, pattern in ATTRIBUTES.items() if pattern.search(lowered)}


def validate_selection(question, sentences, selected):
    """Keep the reader's choice unless stronger evidence for the requested attribute is missing."""
    query = question.casefold().replace("ё", "е")
    wanted = attributes(query)
    if not wanted or not sentences:
        return selected
    tags = [attributes(sentence) for sentence in sentences]
    frequency = Counter(tag for row in tags for tag in row)
    seek_cause = bool(CAUSE_QUERY.search(query))
    seek_action = bool(ACTION_QUERY.search(query)) and not seek_cause
    scores = {}
    for text, row in zip(sentences, tags):
        overlap = wanted.intersection(row)
        score = sum(math.log2((len(sentences) + 1) / frequency[tag]) for tag in overlap)
        imperative = bool(INSTRUCTION.search(text.casefold()))
        if overlap and ((seek_action and imperative) or (seek_cause and not imperative)):
            score += 0.65
        scores[text] = score
    best = max(scores, key=scores.get)
    already = max((scores.get(s, 0.0) for s in selected), default=0.0)
    if best not in selected and scores[best] >= 1.6 and scores[best] - already >= 0.75:
        return [best, *selected[:1]]
    return selected
