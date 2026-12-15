const pullSlop = 8, pullThreshold = 76;

// A tap on a control still belongs to the control. Reserve drags only for
// editors, chart interactions and nested lists that can use this axis.
function usesLocalGesture(target, horizontal) {
  if (target.closest("option, textarea, [contenteditable]:not([contenteditable=false]), [role=slider], input[type=range], .info-plot")) return true;
  if (horizontal && target.closest("input:focus:is([type=search], [type=text], :not([type]))")) return true;
  for (let box = target.closest(".table-scroll, kassa-rows"); box; box = box.parentElement?.closest(".table-scroll, kassa-rows")) {
    if (horizontal ? box.scrollWidth > box.clientWidth + 1 : box.scrollTop > 1) return true;
  }
  return false;
}

function setupTabHighlight(sections, motionAllowed) {
  const navigation = sections[0].parentElement;
  const marker = document.createElement("span");
  marker.className = "tab-highlight";
  marker.setAttribute("aria-hidden", "true");
  navigation.prepend(marker);
  navigation.classList.add("animated-tabs");

  // Tab geometry is fixed for the duration of a drag. Measure it before moving the panels.
  function between(from, to = from) {
    const x = from.offsetLeft, y = from.offsetTop, width = from.offsetWidth, height = from.offsetHeight;
    const dx = to.offsetLeft - x, dy = to.offsetTop - y;
    const dw = to.offsetWidth - width, dh = to.offsetHeight - height;
    return (progress = 0, duration = 0) => {
      const stretch = dy === 0 ? 8 * Math.sin(Math.PI * progress) : 0;
      marker.style.transitionDuration = (motionAllowed() && marker.style.transform ? duration : 0) + "ms";
      marker.style.transform = "translate3d(" + (x + dx * progress - stretch / 2) + "px," +
        (y + dy * progress) + "px,0) scale(" + (width + dw * progress + stretch) / 64 + "," +
        (height + dh * progress) / 48 + ")";
    };
  }
  return between;
}

// WebView may deliver the first significant displacement only on touchend.
// Use the same axis lock and the same motion history for moves and releases.
export function sectionSwipeMotion(origin, time, width) {
  const x = origin.clientX, y = origin.clientY;
  const samples = [{ x, time }];
  let lastFlickAt = -Infinity;
  return {
    id: origin.identifier, x, width, direction: 0, offset: 0,
    update(point, now) {
      const dx = point.clientX - x, dy = Math.abs(point.clientY - y);
      if (!this.direction) {
        if (dy >= 12 && dy > Math.abs(dx)) return false;
        if (Math.abs(dx) >= 12 && Math.abs(dx) >= 1.65 * dy) this.direction = Math.sign(dx);
      }
      // Remember the flick through a brief deceleration. Its start may already
      // be outside the velocity window by the time WebView reports the release.
      if (Math.abs(point.clientX - samples.at(-1).x) >= 4) {
        samples.push({ x: point.clientX, time: now });
        while (samples.length > 2 && now - samples[0].time > 120) samples.shift();
        const recent = (point.clientX - samples[0].x) * this.direction;
        if (recent / Math.max(1, now - samples[0].time) >= .42) lastFlickAt = now;
      }
      return true;
    },
    shouldCommit(point, now) {
      if (!this.direction) return false;
      const distance = (point.clientX - x) * this.direction;
      const last = samples.at(-1);
      // A deliberate flick back cancels even if the finger is still past the threshold.
      if (now - last.time <= 80 && samples.some(s => {
        const back = (s.x - last.x) * this.direction;
        return back >= 12 && back > .25 * (last.time - s.time);
      })) return false;
      const threshold = Math.min(88, Math.max(52, width * .18));
      return distance >= threshold || (distance >= 40 && now - lastFlickAt <= 80);
    }
  };
}

export function setupSectionSwipes(main, enabled, fillSection, navigateToSection, animationsEnabled) {
  const sections = [...document.querySelectorAll('.navigation [data-action="nav"]')];
  const passive = { passive: true };
  const viewport = main.parentElement;
  const header = document.querySelector(".list-bar");
  const edge = document.querySelector(".swipe-edge");
  const sidebar = document.querySelector(".sidebar");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const motionAllowed = () => animationsEnabled() && !reducedMotion.matches;
  const highlightBetween = setupTabHighlight(sections, motionAllowed);
  function placeHighlight(from, to = from, progress = 0, duration = 0) {
    if (from && to) highlightBetween(from, to)(progress, duration);
  }
  const activeSection = () => sections.find(button => button.matches('[aria-current="page"]'));
  let start = null, preview = null, slide = null, completeSlide = null;
  const translate = x => `translate3d(${x}px,0,0)`;

  function clear(restore = true) {
    if (restore && (preview || slide)) placeHighlight(activeSection());
    slide?.forEach(animation => animation.cancel());
    slide = null;
    completeSlide = null;
    edge.removeAttribute("data-side");
    viewport.classList.remove("swipe-settling");
    viewport.removeAttribute("data-drag-side");
    preview?.remove();
    preview = null;
    viewport.style.removeProperty("--swipe-height");
    start = null;
  }

  function showPanel(panel, className) {
    panel.className = "main " + className;
    panel.inert = true;
    panel.setAttribute("aria-hidden", "true");
    for (const el of panel.querySelectorAll("[id]")) el.removeAttribute("id");
    viewport.style.setProperty("--swipe-height", Math.max(0, innerHeight - header.getBoundingClientRect().bottom) + "px");
    viewport.append(panel);
  }

  function animatePanel(node, from, to, duration) {
    return node.animate([{ transform: translate(from) }, { transform: translate(to) }],
      { duration, easing: "cubic-bezier(.27,.56,.27,1)", fill: "forwards" });
  }

  function select(button) {
    if (completeSlide) completeSlide();
    else if (start) clear();
    const current = activeSection();
    const direction = Math.sign(sections.indexOf(button) - sections.indexOf(current));
    if (!current || !direction || !motionAllowed() || !matchMedia("(max-width: 700px)").matches) {
      navigateToSection(button.dataset.key);
      return;
    }
    const width = viewport.clientWidth, oldTop = main.getBoundingClientRect().top;
    const outgoing = document.createElement("div");
    const oldNodes = [...main.childNodes];
    const scrollers = ".table-scroll, kassa-rows, .info-plot";
    const offsets = Array.from(main.querySelectorAll(scrollers), el => [el.scrollLeft, el.scrollTop]);

    // Commit now so a second tap or swipe starts on the selected page.
    navigateToSection(button.dataset.key);
    if (activeSection() !== button) return;
    outgoing.append(...oldNodes);
    preview = outgoing;
    showPanel(outgoing, "tab-outgoing");
    outgoing.style.top = (oldTop - viewport.getBoundingClientRect().top) + "px";
    outgoing.querySelectorAll(scrollers).forEach((el, i) => el.scrollTo(...offsets[i]));
    const duration = 265;
    slide = [animatePanel(main, direction * width, 0, duration),
      animatePanel(outgoing, 0, -direction * width, duration)];
    const finish = () => clear(false);
    completeSlide = finish;
    slide[0].finished.then(() => { if (completeSlide === finish) finish(); }, () => {});
  }

  function track(gesture, next) {
    if (!preview) {
      gesture.highlight = highlightBetween(sections[gesture.section], next);
      preview = document.createElement("div");
      fillSection(preview, next.dataset.key);
      showPanel(preview, "swipe-preview");
      const top = header.getBoundingClientRect().bottom;
      preview.style.top = Math.max(0, top - viewport.getBoundingClientRect().top) + "px";
      viewport.dataset.dragSide = gesture.direction > 0 ? "previous" : "next";
      gesture.scrollOrigin = gesture.direction > 0 ? gesture.width : 0;
    }
    // Move one scroll surface. Both pages keep their original layout and paint.
    viewport.scrollLeft = gesture.scrollOrigin - gesture.offset;
    gesture.highlight(Math.abs(gesture.offset) / gesture.width);
  }

  function trackEdge(gesture, y) {
    if (!edge.hasAttribute("data-side")) {
      const area = viewport.getBoundingClientRect();
      const bar = sidebar.getBoundingClientRect();
      gesture.edgeTop = header.getBoundingClientRect().bottom;
      const bottom = bar.width >= area.width && bar.top > gesture.edgeTop ? bar.top : innerHeight;
      gesture.edgeHeight = Math.min(320, Math.max(0, bottom - gesture.edgeTop));
      gesture.edgeLastTop = bottom - gesture.edgeHeight;
      const left = gesture.direction > 0;
      edge.dataset.side = left ? "left" : "right";
      edge.style.left = (left ? area.left : area.right - edge.clientWidth) + "px";
      edge.style.height = gesture.edgeHeight + "px";
    }
    const top = Math.min(gesture.edgeLastTop, Math.max(gesture.edgeTop, y - gesture.edgeHeight / 2));
    edge.style.top = top + "px";
    edge.style.transform = "scaleX(" + (-Math.expm1(-Math.abs(gesture.offset) / 85)) + ")";
  }

  function settle(commit) {
    const gesture = start;
    start = null;
    if (!gesture) return;
    const next = sections[gesture.section - gesture.direction];
    const finish = () => {
      const navigate = commit && next && !next.disabled && enabled() && !document.hidden && !document.querySelector("dialog[open]") &&
        sections[gesture.section]?.matches('[aria-current="page"]');
      clear(!navigate);
      // Commit the destination and its scroll position before recording another touch.
      if (navigate) navigateToSection(next.dataset.key);
    };
    if (edge.hasAttribute("data-side") && motionAllowed()) {
      const rebound = edge.animate([{ transform: edge.style.transform }, { transform: "scaleX(0)" }],
        { duration: 260, easing: "cubic-bezier(.2,.75,.3,1)", fill: "forwards" });
      slide = [rebound];
      completeSlide = clear;
      rebound.finished.then(() => { if (slide?.[0] === rebound) clear(); }, () => {});
      return;
    }
    if (!preview || !motionAllowed()) return finish();
    const end = commit ? gesture.direction * gesture.width : 0;
    const remaining = Math.min(1, Math.abs(end - gesture.offset) / gesture.width);
    const duration = commit ? 220 + 100 * remaining : 285 + 145 * remaining;
    const target = commit ? next : sections[gesture.section];
    placeHighlight(target, target, 0, duration);
    // A follow-up touch must target the persistent viewport while the old page is replaced.
    viewport.classList.add("swipe-settling");
    const delta = end - gesture.offset;
    slide = [animatePanel(main, 0, delta, duration), animatePanel(preview, 0, delta, duration)];
    completeSlide = finish;
    slide[0].finished.then(() => { if (completeSlide === finish) finish(); }, () => {});
  }
  const cancel = () => settle(false);

  document.addEventListener("touchstart", event => {
    const inside = viewport.contains(event.target) || header.contains(event.target) ||
      event.target.matches(".workspace, .shell");
    if (completeSlide && (inside || preview?.classList.contains("tab-outgoing"))) completeSlide();
    else if (start && event.touches.length > 1) return cancel();
    else clear();
    if (!enabled() || event.touches.length !== 1 || !inside ||
        usesLocalGesture(event.target, true) || document.querySelector("dialog[open]") ||
        window.getSelection()?.isCollapsed === false) return;
    const point = event.touches[0];
    if (point.clientX < 24 || point.clientX > document.documentElement.clientWidth - 24) return;
    const section = sections.indexOf(activeSection());
    if (section < 0) return;
    start = sectionSwipeMotion(point, event.timeStamp, viewport.clientWidth);
    start.section = section;
    start.scroll = window.scrollY;
  }, passive);

  document.addEventListener("touchmove", event => {
    if (!start) return;
    const point = event.touches[0];
    if (event.defaultPrevented || event.touches.length !== 1 || point.identifier !== start.id ||
        (!start.direction && Math.abs(window.scrollY - start.scroll) > 2)) return cancel();
    if (!start.update(point, event.timeStamp)) return cancel();
    if (!start.direction) return;
    const next = sections[start.section - start.direction];
    if (next?.disabled || (!next && !motionAllowed())) return cancel();
    // A batched, non-cancelable move still supplies coordinates. Let native
    // scrolling win if it actually moves the page, otherwise decide on release.
    if (!event.cancelable) return;
    event.preventDefault();
    const dx = point.clientX - start.x;
    start.offset = start.direction * Math.min(start.width, Math.max(0, dx * start.direction));
    if (!next) trackEdge(start, point.clientY);
    else if (motionAllowed()) track(start, next);
  }, { passive: false });

  document.addEventListener("touchend", event => {
    const gesture = start;
    if (!gesture || event.defaultPrevented || event.touches.length || !enabled() || document.querySelector("dialog[open]") ||
        window.getSelection()?.isCollapsed === false || Math.abs(window.scrollY - gesture.scroll) > 2) return cancel();
    const point = event.changedTouches[0];
    if (!point || point.identifier !== gesture.id || !gesture.update(point, event.timeStamp) ||
        !gesture.shouldCommit(point, event.timeStamp)) return cancel();
    if (event.cancelable) event.preventDefault();
    const next = sections[gesture.section - gesture.direction];
    if (!preview && next && !next.disabled && !document.hidden && activeSection() === sections[gesture.section]) {
      // No drag preview was painted. Start a normal transition and commit the
      // destination immediately so another fast gesture starts on that page.
      select(next);
    } else settle(true);
  }, { passive: false });
  window.addEventListener("scroll", () => {
    if (start?.direction && Math.abs(window.scrollY - start.scroll) > 2) cancel();
  }, passive);
  document.addEventListener("touchcancel", cancel, passive);
  document.addEventListener("visibilitychange", clear);
  let width = viewport.clientWidth;
  window.addEventListener("resize", () => {
    if (viewport.clientWidth !== width) clear();
    width = viewport.clientWidth;
  });
  const resizeHighlight = new ResizeObserver(() => {
    if (!start?.direction && !slide) placeHighlight(activeSection());
  });
  sections.forEach(section => resizeHighlight.observe(section));
  function updateHighlight() {
    if (!start?.direction && !slide) {
      const current = activeSection();
      placeHighlight(current, current, 0, 265);
    }
  }
  function resetMotion() {
    if (completeSlide) completeSlide();
    else clear();
    placeHighlight(activeSection());
  }
  reducedMotion.addEventListener("change", resetMotion);
  return { select, updateHighlight, resetMotion };
}

export function setupRefreshControls({ android, available, onRefresh, onError }) {
  const button = document.querySelector("#refresh-data");
  const pull = document.querySelector("#pull-refresh");
  const workspace = document.querySelector(".workspace");
  let working = false, externalBusy = false, start = null;
  let returnTimer;

  function settlePull() {
    if (pull.dataset.state === "idle" || pull.dataset.state === "settling") return;
    clearTimeout(returnTimer);
    pull.dataset.state = "settling";
    returnTimer = setTimeout(() => { pull.dataset.state = "idle"; }, 240);
  }

  function cancelDrag() {
    if (!start) return;
    start = null;
    settlePull();
  }

  function drawPull(dy) {
    const distance = Math.max(0, dy - pullSlop);
    const progress = Math.min(1, distance / (pullThreshold - pullSlop));
    // Both the disc and the edge follow the finger with increasing resistance.
    pull.style.setProperty("--pull-offset", (132 * -Math.expm1(-distance / 115)) + "px");
    pull.style.setProperty("--pull-sag", String(-Math.expm1(-distance / 80)));
    pull.style.setProperty("--pull-ink", String(.3 + .7 * progress));
    pull.style.setProperty("--pull-angle", (-115 + 240 * progress) + "deg");
    pull.style.setProperty("--pull-gap", String(89 - 65 * progress));
    pull.dataset.state = dy >= pullThreshold ? "ready" : "pulling";
  }

  function update() {
    const busy = working || externalBusy;
    button.disabled = busy || !available();
    button.setAttribute("aria-busy", String(busy));
    button.title = busy ? "Обновляем данные…" : "Обновить данные";
    if (button.disabled) cancelDrag();
  }

  async function refresh(fromPull) {
    if (working || externalBusy || !available() || document.querySelector("dialog[open]")) {
      if (fromPull) settlePull();
      return;
    }
    working = true;
    const began = performance.now();
    if (fromPull) pull.dataset.state = "refreshing";
    update();
    try { await onRefresh(); }
    catch (error) { onError(error); }
    finally {
      working = false;
      update();
      if (fromPull && pull.dataset.state === "refreshing") {
        returnTimer = setTimeout(settlePull, Math.max(0, 250 - (performance.now() - began)));
      }
    }
  }
  button.addEventListener("click", () => void refresh(false));

  if (android) {
    document.documentElement.classList.add("android-pull-refresh");
    const atTop = () => window.scrollY <= 1;
    document.addEventListener("touchstart", event => {
      cancelDrag();
      if (event.touches.length !== 1 || !workspace.contains(event.target) || !atTop() || button.disabled ||
          usesLocalGesture(event.target, false) || document.querySelector("dialog[open]") ||
          window.getSelection()?.isCollapsed === false) return;
      const point = event.touches[0];
      start = { x: point.clientX, y: point.clientY, id: point.identifier, dragging: false };
    }, { passive: true });

    workspace.addEventListener("touchmove", event => {
      if (!start) return;
      const point = event.touches[0];
      if (event.touches.length !== 1 || point.identifier !== start.id || !atTop()) return cancelDrag();
      const dx = Math.abs(point.clientX - start.x), dy = point.clientY - start.y;
      if (!event.cancelable || dy < -pullSlop || dx > Math.max(10, dy * .8)) return cancelDrag();
      if (!start.dragging && dy < pullSlop) return;
      event.preventDefault();
      start.dragging = true;
      clearTimeout(returnTimer);
      drawPull(dy);
    }, { passive: false });

    workspace.addEventListener("touchend", event => {
      const last = event.changedTouches[0];
      if (!start) return;
      const ready = start.dragging && pull.dataset.state === "ready" && !event.touches.length &&
        last?.identifier === start.id && last.clientY - start.y >= pullThreshold && atTop();
      if (ready) {
        start = null;
        void refresh(true);
      } else cancelDrag();
    }, { passive: true });
    workspace.addEventListener("touchcancel", cancelDrag, { passive: true });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) cancelDrag();
    });
  }
  update();
  return {
    update,
    setBusy(value) {
      externalBusy = value;
      update();
    }
  };
}
