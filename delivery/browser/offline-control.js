"use strict";

(() => {
  const button = document.getElementById("save-offline");
  const status = document.getElementById("offline-status");
  const bar = document.getElementById("offline-progress");
  if (!button) return;
  if (!window.isSecureContext || !navigator.serviceWorker || !navigator.locks || !window.caches) {
    button.disabled = true;
    status.textContent = "Этот браузер не поддерживает сохранение сайта. Откройте страницу по HTTPS в современном браузере.";
    return;
  }
  const scope = new URL("../", document.currentScript.src);
  async function siteRegistration() {
    const registration = await navigator.serviceWorker.getRegistration(scope.href);
    return registration?.scope === scope.href ? registration : undefined;
  }

  function show(message) {
    if (message.type === "progress") {
      bar.hidden = false;
      bar.max = message.total;
      bar.value = message.done;
      status.textContent = "Подготовлено " + (message.done / 1_000_000).toFixed(1) + " из " +
        (message.total / 1_000_000).toFixed(1) + " МБ · " + message.count + " из " + message.files + " файлов.";
      return;
    }
    bar.hidden = true;
    button.textContent = message.current ? "Проверить обновление" : message.saved ? "Обновить сохранённый сайт" : "Сохранить для показа без интернета";
    if (message.type === "error") {
      const detail = message.cause === "quota" ? "Недостаточно свободного места." :
        message.cause === "version" ? "Сайт обновляется. Попробуйте ещё раз." : "Сохранение прервалось. Проверьте соединение.";
      status.textContent = detail + (message.saved ? " Предыдущая версия готова к показу без сети." :
        " Уже загруженные файлы будут использованы при повторе.");
    } else if (message.current) {
      status.textContent = "Готово. Сайт, чат и распознавание наклеек сохранены на этом устройстве. Можно отключить интернет.";
    } else if (message.saved) {
      status.textContent = "Сохранённая версия готова к показу без сети. Доступно обновление.";
    } else {
      status.textContent = "Полная загрузка — около __DOWNLOAD_MB__ МБ. Нужен интернет. Сохранение начнётся по кнопке.";
    }
  }

  async function activated(registration) {
    const latest = registration.installing || registration.waiting;
    if (latest && latest.state !== "activated") {
      await new Promise((resolve, reject) => {
        const changed = () => {
          if (latest.state === "activated") { latest.removeEventListener("statechange", changed); resolve(); }
          if (latest.state === "redundant") { latest.removeEventListener("statechange", changed); reject(Error("install")); }
        };
        latest.addEventListener("statechange", changed);
        changed();
      });
    }
    return registration.active || (await navigator.serviceWorker.ready).active;
  }

  function talk(worker, command) {
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      let timer;
      function armTimeout() {
        clearTimeout(timer);
        timer = setTimeout(() => { channel.port1.close(); reject(Error("worker-timeout")); }, 120000);
      }
      channel.port1.onmessage = ({data}) => {
        armTimeout();
        show(data);
        if (data.type !== "progress" || command === "status") {
          clearTimeout(timer); channel.port1.close(); resolve();
        }
      };
      armTimeout();
      worker.postMessage(command, [channel.port2]);
    });
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = "Проверяем версию сайта…";
    try {
      let registration = await siteRegistration();
      if (!registration) {
        registration = await navigator.serviceWorker.register(new URL("service-worker.js", scope), {scope: scope.href, updateViaCache: "none"});
      } else if (navigator.onLine) {
        await registration.update();
      }
      await talk(await activated(registration), "prepare");
    } catch {
      status.textContent = "Подготовка не завершилась. Проверьте соединение и попробуйте снова.";
    } finally {
      button.disabled = false;
    }
  });

  siteRegistration().then(async registration => {
    if (button.disabled) return;
    if (registration?.active) await talk(registration.active, "status");
    else show({type: "status", saved: false, current: false});
  }).catch(() => {
    status.textContent = "Браузер не разрешил доступ к хранилищу сайта.";
  });
})();
