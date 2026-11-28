"use strict";

const frame = document.querySelector("iframe[data-site]");
const assistant = document.getElementById("assistant-link").href;
function openAssistant() {
  if (frame.src !== assistant) frame.src = assistant;
}
if (navigator.onLine) {
  const target = new URL(frame.dataset.site);
  const offer = new URLSearchParams(location.search).get("offer");
  if (/^(?:H(?:100|400|1000)|T(?:100|250|400|500|800|1000))$/.test(offer)) {
    target.searchParams.set("offer", offer);
  }
  frame.src = target.href;
} else {
  openAssistant();
}
window.addEventListener("offline", openAssistant);
