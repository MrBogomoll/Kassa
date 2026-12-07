export const selectedValueButton = CSS.supports("appearance", "base-select") && CSS.supports("selector(select::picker(select))")
  ? "<button type=\"button\"><selectedcontent></selectedcontent></button>" : "";

export function setupListPicker({ onSelect, onCreate }) {
  const select = document.querySelector("#list-picker");
  const create = document.querySelector("#create-list");
  let currentId = "";
  let busy = false;

  function setBusy(value) {
    busy = value;
    select.disabled = busy || !select.options.length;
    create.disabled = busy;
  }

  select.addEventListener("change", () => {
    const requestedId = select.value;
    select.value = currentId;
    if (!busy && requestedId && requestedId !== currentId) onSelect(requestedId);
  });
  create.addEventListener("click", () => { if (!busy) onCreate(); });

  return {
    setBusy,
    render(lists, activeId) {
      const options = document.createDocumentFragment();
      for (const list of lists) {
        const option = document.createElement("option");
        option.value = list.id;
        option.textContent = list.name.slice(0, 80);
        options.append(option);
      }
      select.replaceChildren(options);
      if (selectedValueButton) select.insertAdjacentHTML("afterbegin", selectedValueButton);
      currentId = activeId;
      select.value = currentId;
      select.title = select.selectedOptions[0]?.textContent || "";
      setBusy(busy);
    },
  };
}
