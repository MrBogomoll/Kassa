from base64 import b64encode
from hashlib import sha256
from pathlib import Path
import json
import re
import sys

app = Path(__file__).resolve().parents[1]
web = app / "web"
target = Path(sys.argv[1])
scripts = []
repository = (app / "updates" / "repository.txt").read_text(encoding="utf-8-sig").strip()
if repository and (not re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?/[a-zA-Z0-9_.-]{1,100}", repository)
                   or repository.split("/")[1] in (".", "..")):
    raise ValueError("updates/repository.txt must be empty or contain a GitHub owner/repository identifier")

for name in ("list-lifecycle.mjs", "model.mjs", "xlsx.mjs", "xlsx-writer.mjs", "report-xlsx.mjs", "debt-xlsx.mjs", "undo.mjs", "store.mjs", "membership.mjs", "large-lists.mjs", "debt-charts.mjs", "infographics.mjs", "releases.mjs", "undo-ui.mjs", "list-picker.mjs", "cloud-files.mjs", "folder-sync.mjs", "cloud-transfer.mjs", "google-drive-sync.mjs", "yandex-disk-sync.mjs", "single-sync.mjs", "auto-cloud-sync.mjs", "refresh-controls.mjs", "participant-sort.mjs", "app.mjs"):
    script = (web / name).read_text(encoding="utf-8")
    if name == "releases.mjs":
        script = script.replace('const releaseRepository = "";', f'const releaseRepository = {json.dumps(repository)};')
    script = re.sub(r"^import [^\n]+;\n", "", script, flags=re.MULTILINE)
    script = re.sub(r"^export ", "", script, flags=re.MULTILINE)
    if "</script" in script.lower():
        raise ValueError(f"{name} cannot be embedded inline.")
    scripts.append(script.strip())

bundle = "\n\n".join(scripts) + "\n"
script_hash = b64encode(sha256(bundle.encode("utf-8")).digest()).decode("ascii")
policy = (
    "default-src 'none'; "
    f"script-src 'sha256-{script_hash}'; "
    "style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; "
    "connect-src https://www.googleapis.com/drive/v3/ https://www.googleapis.com/upload/drive/v3/ "
    "https://cloud-api.yandex.net/v1/disk/resources https://cloud-api.yandex.net/v1/disk/resources/ "
    "https://*.disk.yandex.net/upload-target/ https://*.dst.yandex.net/upload-target/ "
    "https://*.disk.yandex.ru/disk/ https://*.dst.yandex.ru/disk/ https://*.disk.yandex.net/disk/ "
    "https://*.dst.yandex.net/disk/ https://*.disk.yandex.com/disk/ https://*.dst.yandex.com/disk/ "
    "https://*.storage.yandex.net"
)
if repository:
    policy += f" https://api.github.com/repos/{repository}/releases/latest"
icon = b64encode((app / "assets" / "fox.png").read_bytes()).decode("ascii")
template = (web / "index.html").read_text(encoding="utf-8").replace("__APP_ICON__", f"data:image/png;base64,{icon}")
css = "\n\n".join((web / name).read_text(encoding="utf-8") for name in ("app.css", "infographics.css", "debt-charts.css", "large-lists.css"))
html = template.replace("__CSP__", policy).replace("__STYLE__", css).replace("__SCRIPT__", bundle)
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text(html, encoding="utf-8", newline="\n")
