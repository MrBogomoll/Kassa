// The web bundler fills this constant from updates/repository.txt.
const releaseRepository = "";

const releasePackages = {
  android: "Android.apk",
  windows: "Windows-x64-Setup.exe"
};
const stableTag = /^v?((?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4}))$/;
const installedRelease = /^(\d+\.\d+\.\d+)(?:_b\.[1-9]\d*)?$/;

function stableUpdateAvailable(version, current) {
  const installed = installedRelease.exec(current);
  if (!installed) throw new Error("Не удалось определить установленную версию.");
  const currentParts = installed[1].split(".").map(Number);
  const nextParts = version.split(".").map(Number);
  for (let i = 0; i < nextParts.length; i++) {
    if (nextParts[i] !== currentParts[i]) return nextParts[i] > currentParts[i];
  }
  // A local _b.N is built after the stable release with this same base.
  return false;
}

export async function checkStableRelease(platform, currentVersion) {
  if (!releaseRepository) return { status: "notConfigured" };
  if (!Object.hasOwn(releasePackages, platform)) throw new Error("Выберите версию приложения для Windows или Android.");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  let release;
  try {
    const response = await fetch("https://api.github.com/repos/" + releaseRepository + "/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      signal: controller.signal
    });
    if (response.status === 404) throw new Error("Публичный стабильный релиз пока недоступен.");
    if (response.status === 403 || response.status === 429) throw new Error("GitHub ограничил доступ. Повторите проверку позже.");
    if (!response.ok) throw new Error("GitHub не смог выдать сведения об обновлении. Повторите проверку позже.");
    release = await response.json();
  } catch (error) {
    if (controller.signal.aborted) throw new Error("GitHub не ответил вовремя. Повторите проверку.");
    if (error instanceof TypeError) throw new Error("Не удалось подключиться к GitHub. Проверьте интернет и повторите попытку.");
    if (error instanceof SyntaxError) throw new Error("Не удалось прочитать описание релиза GitHub.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  const tag = release?.tag_name;
  const version = typeof tag === "string" && stableTag.exec(tag)?.[1];
  if (!version || version.split(".").some(part => Number(part) > 65535) ||
      release.draft !== false || release.prerelease !== false) {
    throw new Error("У опубликованного релиза отсутствует стабильная версия.");
  }
  if (!stableUpdateAvailable(version, currentVersion)) return { status: "current", version };

  const filename = "Kassa-" + version + "-" + releasePackages[platform];
  const asset = Array.isArray(release.assets) && release.assets.find(item => item?.name === filename);
  const url = "https://github.com/" + releaseRepository + "/releases/download/" + tag + "/" + filename;
  if (!asset || asset.state !== "uploaded" || asset.browser_download_url !== url ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 512 * 1024 * 1024 ||
      !/^sha256:[0-9a-f]{64}$/i.test(asset.digest ?? "")) {
    throw new Error("В стабильном релизе отсутствует готовый к скачиванию файл для этой платформы.");
  }
  return { status: "available", tag, version, size: asset.size };
}
