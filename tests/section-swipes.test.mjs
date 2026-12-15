import test from "node:test";
import assert from "node:assert/strict";
import { sectionSwipeMotion } from "../web/refresh-controls.mjs";

function recognize(samples, width = 393) {
  const motion = sectionSwipeMotion({ clientX: 185, clientY: 300 }, 0, width);
  for (const [i, [ms, dx, dy = 0]] of samples.entries()) {
    const point = { clientX: 185 + dx, clientY: 300 + dy };
    if (!motion.update(point, ms)) return 0;
    if (i === samples.length - 1) return motion.shouldCommit(point, ms) ? motion.direction : 0;
  }
}

test("the release alone can establish a horizontal swipe in either direction", () => {
  for (const width of [360, 393, 430, 800]) {
    for (const sign of [-1, 1]) {
      assert.equal(recognize([[67, sign * width * .38, width * .06]], width), sign);
      assert.equal(recognize([[10, sign * 6, 1], [48, sign * 51, 4]], width), sign);
    }
  }
});

test("flick speed survives a short pause and slight fingertip jitter on release", () => {
  assert.equal(recognize([[86, 52], [145, 52]]), 1);
  assert.equal(recognize([[86, 52], [145, 58]]), 1);
  assert.equal(recognize([[76, -50], [142, -53]]), -1);
  assert.equal(recognize([[96, -48], [129, -48]]), -1);
});

test("a held or slow short drag rolls back while a long slow drag still navigates", () => {
  assert.equal(recognize([[42, -53], [212, -53]]), 0);
  assert.equal(recognize([[107, 20], [209, 48], [260, 50]]), 0);
  assert.equal(recognize([[107, 20], [209, 48], [490, 101]]), 1);
});

test("a quick reversal cancels a swipe beyond the distance threshold", () => {
  assert.equal(recognize([[45, -119], [70, -88], [81, -88]]), 0);
  assert.equal(recognize([[45, 119], [70, 88], [81, 88]]), 0);
  assert.equal(recognize([[25, -41], [55, -34], [105, -96]]), -1);
});

test("small taps, tiny flicks, diagonal and vertical gestures never acquire the page", () => {
  assert.equal(recognize([[30, 0]]), 0);
  assert.equal(recognize([[30, 36]]), 0);
  assert.equal(recognize([[72, 96, 65]]), 0);
  assert.equal(recognize([[15, 1, 18], [64, 102, 30]]), 0);
  assert.equal(recognize([[15, -25, 3], [64, -99, 49]]), -1);
});
