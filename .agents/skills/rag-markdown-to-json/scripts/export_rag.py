"""Export SkyNet catalog Markdown as searchable, source-linked JSON."""

import argparse
import json
import os
import re
import tempfile
from datetime import date
from pathlib import Path


HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
SNAPSHOT = re.compile(r"(?m)^Дата среза\s*[—–-]\s*(\d{4}-\d{2}-\d{2})\.")
DELIMITER = re.compile(r":?-{3,}:?")
NUMBER = re.compile(r"[+-]?(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d+)?")
ENTITY_KEYS = ("tariff_id", "product_id", "device_id", "service_id", "zone_id")
BACKTICK = "`"


def cells(line):
    stripped = line.strip()
    if not (stripped.startswith("|") and stripped.endswith("|")):
        raise ValueError("строка таблицы должна начинаться и заканчиваться символом |")
    return [
        cell.strip().replace(r"\|", "|")
        for cell in re.split(r"(?<!\\)\|", stripped[1:-1])
    ]


def typed_value(column, value):
    if len(value) >= 2 and value.startswith(BACKTICK) and value.endswith(BACKTICK):
        value = value[1:-1]
    if value in ("", "null"):
        return None
    if column.endswith("_id") or column == "hardware_revision":
        return value
    if column == "Подключить до":
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            raise ValueError("дата подключения должна иметь формат YYYY-MM-DD")
        return date.fromisoformat(value).isoformat()
    if value in ("true", "false"):
        return value == "true"
    if NUMBER.fullmatch(value):
        number = re.sub(r"[ \u00a0\u202f]", "", value).replace(",", ".")
        return float(number) if "." in number else int(number)
    return value


def read_table(lines, start):
    columns = [cell.strip(BACKTICK) for cell in cells(lines[start])]
    if any(not column for column in columns) or len(set(columns)) != len(columns):
        raise ValueError("заголовки таблицы должны быть заполнены и уникальны")
    delimiter = cells(lines[start + 1]) if start + 1 < len(lines) else []
    if len(delimiter) != len(columns) or not all(map(DELIMITER.fullmatch, delimiter)):
        raise ValueError("ожидается строка разделителей с тем же числом колонок")
    return columns


def export_document(path):
    source_path = path.resolve().relative_to(Path.cwd()).as_posix()
    markdown = path.read_text(encoding="utf-8-sig")
    dates = SNAPSHOT.findall(markdown)
    if len(dates) != 1:
        raise ValueError(f"{source_path}: укажите одну дату среза в формате YYYY-MM-DD")
    snapshot_date = date.fromisoformat(dates[0]).isoformat()
    lines = markdown.splitlines()
    headings = []
    chunks = []
    positions = {}
    known_ids = set()
    zone_ids = set()
    tariff_zones = []
    index = 0

    def append_chunk(start, end, body, data=None, entity=None):
        titles = [title for _, title in headings]
        kind = "paragraph" if data is None else "table_row"
        if entity is None:
            section = " / ".join(titles)
            counter_key = (section, kind)
            positions[counter_key] = positions.get(counter_key, 0) + 1
            entity = f"{kind}:{section}:{positions[counter_key]}"
        chunk_id = f"{source_path}::{entity}"
        if chunk_id in known_ids:
            raise ValueError(f"повторяется идентификатор {entity}")
        known_ids.add(chunk_id)
        chunks.append({
            "id": chunk_id,
            "kind": kind,
            "snapshot_date": snapshot_date,
            "text": "\n".join(filter(None, (" → ".join(titles), body))),
            "data": data,
            "source": {
                "path": source_path,
                "headings": titles,
                "line_start": start + 1,
                "line_end": end + 1,
            },
        })

    while index < len(lines):
        line = lines[index].strip()
        start = index
        if not line:
            index += 1
            continue
        heading = HEADING.fullmatch(line)
        if heading:
            level = len(heading[1])
            while headings and headings[-1][0] >= level:
                headings.pop()
            headings.append((level, heading[2]))
            index += 1
            continue
        try:
            if line.startswith("|"):
                columns = read_table(lines, index)
                index += 2
                if index == len(lines) or not lines[index].lstrip().startswith("|"):
                    raise ValueError("таблица должна содержать хотя бы одну строку данных")
                while index < len(lines) and lines[index].lstrip().startswith("|"):
                    start = index
                    values = cells(lines[index])
                    if len(values) != len(columns):
                        raise ValueError(f"ожидается {len(columns)} ячеек, получено {len(values)}")
                    data = {
                        column: typed_value(column, value)
                        for column, value in zip(columns, values)
                    }
                    key = next((key for key in ENTITY_KEYS if key in data), None)
                    entity = None
                    if key:
                        if data[key] is None:
                            raise ValueError(f"пропущен {key}")
                        entity = f"{key}:{data[key]}"
                        if "hardware_revision" in data:
                            if data["hardware_revision"] is None:
                                raise ValueError("пропущена аппаратная ревизия")
                            entity += f":{data['hardware_revision']}"
                    if key == "zone_id":
                        zone_ids.add(data["zone_id"])
                    if key == "tariff_id":
                        tariff_zones.append((start, data.get("zone_id")))
                    body = "\n".join(
                        f"{column}: {value}" for column, value in zip(columns, values)
                        if data[column] is not None
                    )
                    append_chunk(index, index, body, data, entity)
                    index += 1
                continue
            while index < len(lines):
                candidate = lines[index].strip()
                if not candidate or candidate.startswith("|") or HEADING.fullmatch(candidate):
                    break
                index += 1
            append_chunk(start, index - 1, "\n".join(lines[start:index]))
        except ValueError as error:
            raise ValueError(f"{source_path}:{start + 1}: {error}") from error

    for start, zone in tariff_zones:
        if zone not in zone_ids:
            raise ValueError(f"{source_path}:{start + 1}: неизвестный zone_id {zone!r}")
    return chunks


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", metavar="MARKDOWN", nargs="+", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    temporary_path = None
    try:
        paths = [path.resolve() for path in args.inputs]
        if len(set(paths)) != len(paths):
            raise ValueError("один из исходных файлов указан несколько раз")
        if args.output.suffix.lower() != ".json" or args.output.resolve() in paths:
            raise ValueError("укажите отдельный выходной файл с расширением .json")
        chunks = [chunk for path in paths for chunk in export_document(path)]
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="\n", dir=args.output.parent, delete=False
        ) as output:
            temporary_path = Path(output.name)
            json.dump({"schema_version": 1, "chunks": chunks}, output, ensure_ascii=False,
                      indent=2, allow_nan=False)
            output.write("\n")
        os.replace(temporary_path, args.output)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Ошибка выгрузки: {error}\n")
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
    print(f"{len(chunks)} chunks -> {args.output}")


if __name__ == "__main__":
    main()
