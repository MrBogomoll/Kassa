const windowedListThreshold = 120;
const windowedBlockSize = 12;
const pendingWindowedLists = new Map();
let nextWindowedList = 0;

export function windowedList(items, renderRow, { label, head = "", columns = 1 } = {}) {
  if (items.length <= windowedListThreshold) {
    const body = items.map(renderRow).join("");
    return head ? `<table class="list-table">${head}<tbody>${body}</tbody></table>` : body;
  }
  // Rendering callers insert their HTML synchronously. A discarded render must not retain its rows.
  const key = String(++nextWindowedList);
  pendingWindowedLists.set(key, { items, renderRow, label, head, columns });
  queueMicrotask(() => pendingWindowedLists.delete(key));
  return `<kassa-rows data-list="${key}"></kassa-rows>`;
}

if (typeof customElements !== "undefined" && !customElements.get("kassa-rows")) {
  customElements.define("kassa-rows", class extends HTMLElement {
    connectedCallback() {
      this.config ||= pendingWindowedLists.get(this.dataset.list);
      if (!this.config) return;
      const { items, label, head } = this.config;
      this.scroller = this.closest(".history-scroll") || this;
      this.classList.toggle("inside-history", this.scroller !== this);
      if (this.scroller === this) {
        this.setAttribute("role", "region");
        this.setAttribute("aria-label", `${label}, записей: ${items.length}`);
        this.tabIndex = 0;
      }
      this.innerHTML = head
        ? `<table class="list-table" aria-rowcount="${items.length + 1}">${head}</table>`
        : '<div role="list"></div>';
      this.body = this.firstElementChild;
      this.before = this.makeSpacer();
      this.after = this.makeSpacer();
      this.body.append(this.before, this.after);
      this.blocks = new Map();
      this.heights = Array.from({ length: Math.ceil(items.length / windowedBlockSize) }, (_, index) => {
        const remaining = items.length - index * windowedBlockSize;
        return Math.min(windowedBlockSize, remaining) * (head ? 46 : 68);
      });
      this.sumHeights();
      this.schedule = () => {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); });
      };
      this.sizes = new ResizeObserver(this.schedule);
      this.sizes.observe(this.scroller);
      this.scroller.addEventListener("scroll", this.schedule, { passive: true });
      this.goToEdge = event => {
        if (event.defaultPrevented || event.altKey || event.metaKey || event.shiftKey ||
            !["Home", "End"].includes(event.key) || event.target.closest("input,textarea,select,[contenteditable=true]")) return;
        const end = event.key === "End";
        const action = event.target.closest("[data-action]")?.dataset.action;
        event.preventDefault();
        this.scroller.scrollTop = end ? this.scroller.scrollHeight : 0;
        this.draw();
        if (action) {
          const index = end ? this.heights.length - 1 : 0;
          const block = this.blocks.get(index);
          const row = end ? block?.lastElementChild : block?.firstElementChild;
          Array.from(row?.querySelectorAll("[data-action]") || []).find(button => button.dataset.action === action)?.focus({ preventScroll: true });
        }
      };
      this.scroller.addEventListener("keydown", this.goToEdge);
      this.draw();
    }

    disconnectedCallback() {
      if (!this.sizes) return;
      this.scroller.removeEventListener("scroll", this.schedule);
      this.scroller.removeEventListener("keydown", this.goToEdge);
      this.sizes.disconnect();
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }

    // Keep measurements across a payment edit. Reverting to estimated heights
    // would move the visible rows even if we restored the same scrollTop.
    restorePosition(previous, top) {
      if (previous.config.items.length === this.config.items.length) {
        this.heights = previous.heights.slice();
        this.sumHeights();
        this.draw();
      }
      this.scroller.scrollTop = top;
      this.draw();
    }

    makeSpacer() {
      const node = document.createElement(this.config.head ? "tbody" : "div");
      node.className = "window-spacer";
      node.setAttribute("aria-hidden", "true");
      if (this.config.head) node.insertRow().insertCell().colSpan = this.config.columns;
      return node;
    }

    setSpacer(node, height) {
      const element = this.config.head ? node.firstElementChild.firstElementChild : node;
      const value = `${Math.max(height, 0)}px`;
      if (element.style.height !== value) element.style.height = value;
    }

    sumHeights() {
      const offsets = [0];
      for (const height of this.heights) offsets.push(offsets[offsets.length - 1] + height);
      this.offsets = offsets;
    }

    blockAt(offset) {
      let first = 0;
      let end = this.heights.length;
      while (first + 1 < end) {
        const middle = Math.floor((first + end) / 2);
        if (this.offsets[middle] <= offset) first = middle;
        else end = middle;
      }
      return first;
    }

    makeBlock(index) {
      const { head, items, renderRow } = this.config;
      const start = index * windowedBlockSize;
      const block = document.createElement(head ? "tbody" : "div");
      if (!head) block.setAttribute("role", "presentation");
      block.innerHTML = items.slice(start, start + windowedBlockSize).map((item, offset) => renderRow(item, start + offset)).join("");
      for (let offset = 0; offset < block.children.length; offset++) {
        const row = block.children[offset];
        if (head) row.setAttribute("aria-rowindex", start + offset + 2);
        else {
          row.setAttribute("role", "listitem");
          row.setAttribute("aria-setsize", items.length);
          row.setAttribute("aria-posinset", start + offset + 1);
        }
      }
      this.blocks.set(index, block);
      this.sizes.observe(block);
      return block;
    }

    draw() {
      const viewport = this.scroller.getBoundingClientRect();
      const bodyStart = this.body.getBoundingClientRect().top + (this.body.tHead?.getBoundingClientRect().height || 0);
      const scroll = Math.max(0, viewport.top - bodyStart);
      const visible = this.scroller.clientHeight || Math.min(innerHeight * 0.65, 600);
      const lastIndex = this.heights.length - 1;
      const anchor = this.blockAt(scroll);
      const first = Math.max(0, anchor - 1);
      const last = Math.min(lastIndex, this.blockAt(scroll + visible) + 1);
      const previousScroll = this.scroller.scrollTop;
      const atEnd = previousScroll > 0 && this.scroller.scrollHeight - previousScroll - visible < 2;
      for (const [index, block] of this.blocks) {
        if (index >= first && index <= last) continue;
        if (block.contains(document.activeElement)) this.scroller.focus({ preventScroll: true });
        this.sizes.unobserve(block);
        block.remove();
        this.blocks.delete(index);
      }
      let next = this.after;
      for (let index = last; index >= first; index--) {
        const block = this.blocks.get(index) || this.makeBlock(index);
        if (block.nextElementSibling !== next) this.body.insertBefore(block, next);
        next = block;
      }
      const previousAnchor = this.offsets[anchor];
      let changed = false;
      for (const [index, block] of this.blocks) {
        const measured = block.getBoundingClientRect().height;
        if (measured <= 0 || Math.abs(measured - this.heights[index]) < 0.5) continue;
        this.heights[index] = measured;
        changed = true;
      }
      if (changed) this.sumHeights();
      this.setSpacer(this.before, this.offsets[first]);
      this.setSpacer(this.after, this.offsets[lastIndex + 1] - this.offsets[last + 1]);
      if (previousScroll > 0) {
        // Measuring new blocks can temporarily clamp scrollTop while the old spacers are still present.
        const restored = atEnd ? this.scroller.scrollHeight - visible : previousScroll + this.offsets[anchor] - previousAnchor;
        if (Math.abs(this.scroller.scrollTop - restored) > 0.5) this.scroller.scrollTop = restored;
      }
    }
  });
}
