const pullIgnore = "button, a, label, input, select, textarea, summary, [contenteditable]:not([contenteditable=false]), [role=slider], kassa-rows, .info-plot, .table-scroll";

export function setupRefreshControls({ android, available, onRefresh, onError }) {
  const button = document.querySelector("#refresh-data");
  const hint = document.querySelector("#pull-refresh-hint");
  const workspace = document.querySelector(".workspace");
  let working = false, externalBusy = false, start = null;

  function update() {
    const busy = working || externalBusy;
    button.disabled = busy || !available();
    button.setAttribute("aria-busy", String(busy));
    button.title = busy ? "Обновляем данные…" : "Обновить данные";
  }

  async function refresh() {
    if (working || externalBusy || !available() || document.querySelector("dialog[open]")) return;
    working = true;
    update();
    try { await onRefresh(); }
    catch (error) { onError(error); }
    finally { working = false; update(); }
  }
  button.addEventListener("click", refresh);

  function cancelPull() {
    start = null;
    hint.hidden = true;
  }
  if (android) {
    document.documentElement.classList.add("android-pull-refresh");
    const atTop = () => window.scrollY <= 1;
    workspace.addEventListener("touchstart", event => {
      cancelPull();
      if (event.touches.length !== 1 || !atTop() || button.disabled ||
          event.target.closest(pullIgnore) || document.querySelector("dialog[open]") ||
          window.getSelection()?.isCollapsed === false) return;
      const point = event.touches[0];
      start = { x: point.clientX, y: point.clientY, id: point.identifier, ready: false };
    }, { passive: true });

    workspace.addEventListener("touchmove", event => {
      if (!start) return;
      const point = event.touches[0];
      if (event.touches.length !== 1 || point.identifier !== start.id || !atTop()) return cancelPull();
      const dx = Math.abs(point.clientX - start.x), dy = point.clientY - start.y;
      if (dy < -8 || dx > Math.max(10, dy * .8)) return cancelPull();
      if (dy < 8) { start.ready = false; hint.hidden = true; return; }
      if (event.cancelable) event.preventDefault();
      start.ready = dy >= 76;
      const text = start.ready ? "Отпусти, чтобы обновить" : "Потяни ниже";
      if (hint.textContent !== text) hint.textContent = text;
      hint.hidden = false;
    }, { passive: false });

    workspace.addEventListener("touchend", event => {
      const last = event.changedTouches[0];
      const ready = start?.ready && !event.touches.length && last?.identifier === start.id &&
        last.clientY - start.y >= 76 && atTop();
      cancelPull();
      if (ready) void refresh();
    }, { passive: true });
    workspace.addEventListener("touchcancel", cancelPull, { passive: true });
    document.addEventListener("visibilitychange", cancelPull);
  }
  update();
  return {
    update,
    setBusy(value) {
      externalBusy = value;
      if (value) cancelPull();
      update();
    }
  };
}
