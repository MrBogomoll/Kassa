// Run inside the Android page. WebView can batch moves or report only the final
// coordinates on release. Supply exact event times, independent of test CPU load.
export async function checkFastSwipes() {
  const current = () => document.querySelector('.navigation [aria-current=page]').dataset.key;
  const viewport = document.querySelector(".section-viewport");
  const failures = [];
  let id = 0;
  function swipe(samples, target = document.querySelector("main h1")) {
    ++id;
    let prevented;
    for (const [i, [ms, dx, dy = 0, cancelable = true]] of samples.entries()) {
      const last = i === samples.length - 1;
      const point = { identifier: id, clientX: 187 + dx, clientY: 320 + dy };
      const event = new Event(last ? "touchend" : i ? "touchmove" : "touchstart", { bubbles: true, cancelable });
      Object.defineProperties(event, {
        timeStamp: { value: ms }, touches: { value: last ? [] : [point] }, changedTouches: { value: [point] }
      });
      prevented = !target.dispatchEvent(event);
    }
    return prevented;
  }
  async function expect(section, label) {
    await Promise.all(viewport.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
    if (current() !== section) failures.push(label + ": expected " + section + ", got " + current());
  }
  async function month() {
    document.querySelector('.navigation [data-key="month"]').click();
    await Promise.resolve();
  }

  await month();
  const control = document.querySelector("#create-list");
  if (swipe([[0, 0], [47, 0]], control)) failures.push("blocked a tap");
  if (!swipe([[0, 0], [46, -94, 7]], control)) failures.push("did not suppress a tap after a flick");
  await expect("people", "only release coordinates");
  await month();
  swipe([[0, 0], [12, -6, 2], [49, -53, 4]]);
  await expect("people", "first move below slop");
  await month();
  swipe([[0, 0], [86, -52], [145, -52]]);
  await expect("people", "short pause at release");
  await month();
  swipe([[0, 0], [11, -7], [48, -93, 12, false], [66, -121, 20, false]]);
  await expect("people", "coalesced non-cancelable move");

  for (const [label, samples] of [
    ["short hold", [[0, 0], [47, -54], [217, -54]]],
    ["short slow drag", [[0, 0], [95, -22], [196, -46], [210, -49]]],
    ["diagonal release", [[0, 0], [59, -96, 65]]],
    ["vertical first", [[0, 0], [21, -3, -35], [61, -103, -43]]],
    ["finger reversed", [[0, 0], [45, -119], [70, -88], [81, -88]]],
    ["tiny flick", [[0, 0], [23, -36]]]
  ]) {
    await month();
    swipe(samples);
    await expect("month", label);
  }

  // No waits between touches. Hit the actual content during the previous landing.
  await month();
  for (const sign of [-1, 1]) {
    for (let n = 0; n < 4; n++) {
      const target = document.elementFromPoint(187, 174);
      swipe(n % 2 ? [[0, 0], [10, 5 * sign], [67, 141 * sign, 21]]
        : [[0, 0], [37, 87 * sign, 4], [76, 120 * sign, 12]], target);
    }
    await expect(sign < 0 ? "data" : "month", "four fast swipes " + sign);
  }
  return failures;
}
