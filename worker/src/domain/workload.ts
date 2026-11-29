import type { NeedsProfile } from "../types.ts";

/** The practical reason for choosing a speed, shared by quotes and consultations. */
export function workloadReason(needs: Partial<NeedsProfile>): string | null {
  if (needs.fileUploads)
    return "Для отправки файлов в облако или на сервер нужно уточнить скорость отдачи. В карточке указана скорость скачивания.";
  if (needs.largeDownloads)
    return "Чем выше скорость скачивания, тем меньше ждать большой файл, если сервер и домашняя сеть успевают его передавать.";
  if (needs.occasionalLargeDownloads)
    return "Когда скачиваете большой файл лишь изредка, доплата за скорость в основном экономит время именно в эти дни.";
  if (needs.simultaneousCalls && needs.highResVideo)
    return "Когда дома смотрят кино и одновременно созваниваются, звонок и видео делят скорость подключения.";
  if (needs.simultaneousCalls)
    return (needs.simultaneousCallsCount ?? 0) > 1
      ? "При нескольких одновременных звонках все участники дома делят скорость подключения, поэтому пригодится запас."
      : "Для одного интернет-звонка обычно хватает базовой скорости. Важнее, чтобы связь не прерывалась.";
  if (needs.highResVideo)
    return "Для фильма или сериала на одном экране обычно хватает базовой скорости. Запас пригодится, если смотреть сразу на нескольких экранах.";
  if (needs.gaming)
    return "Для онлайн-игры важна задержка. Повышение скорости само по себе не уменьшает пинг.";
  if (needs.lightBrowsing)
    return "Для переписки и чтения новостей обычно хватает базовой скорости: сообщения и страницы занимают мало трафика.";
  return null;
}
