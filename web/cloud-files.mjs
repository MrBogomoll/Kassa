const cloudDrives = new Map([
  ["yandex", "Яндекс Диск"],
  ["google", "Google Диск"],
  ["onedrive", "OneDrive"]
]);

export function preferredCloud(listId) {
  try {
    const stored = localStorage.getItem("kassa.cloud-picker." + listId);
    if (cloudDrives.has(stored)) return stored;
  } catch { /* The system picker can be used without saved UI preferences. */ }
  return "onedrive";
}

export function rememberCloud(listId, provider) {
  if (!cloudDrives.has(provider)) return;
  try { localStorage.setItem("kassa.cloud-picker." + listId, provider); } catch { /* Optional preference. */ }
}

export function listFilename(list) {
  const name = list.name.replace(/[^\p{L}\p{N} _-]/gu, "_").slice(0, 60);
  return "Kassa-" + name;
}

export function cloudInstructions(provider, windows) {
  const name = cloudDrives.get(provider);
  return windows
    ? `Войди в ${name} на ПК и выбери папку этого облака в Проводнике. На телефоне используй тот же аккаунт.`
    : `Войди в ${name} на телефоне. Если в системном проводнике нельзя выбрать облачную папку для записи, настрой в FolderSync двусторонний обмен с ${name} и укажи папку телефона.`;
}

export function cloudPickerFields(provider, windows) {
  const options = Array.from(cloudDrives, ([id, name]) =>
    `<option value="${id}"${provider === id ? " selected" : ""}>${name}</option>`).join("");
  return `<div class="filter cloud-provider-field"><label class="label" for="cloud-provider">Облако в проводнике</label>
    <select id="cloud-provider">${options}</select></div>
    <p class="hint" id="cloud-instructions">${cloudInstructions(provider, windows)}</p>`;
}
