"""Package the plugin with the digest of the existing versioned widget build."""

from base64 import b64encode
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from zipfile import ZIP_STORED, ZipFile, ZipInfo


integration = Path(__file__).resolve().parent
repo = integration.parents[1]
slug = "blue-lines-ai-chat"
plugin = integration / slug
widget = repo / "apps/widget/dist"
manifest = json.loads((widget / "manifest.json").read_text(encoding="utf-8"))
version = manifest["version"]
digest = "sha256-" + b64encode(sha256((widget / "widget.js").read_bytes()).digest()).decode("ascii")
contract = (repo / "packages/shared/src/widget-contract.ts").read_text(encoding="utf-8")
release = (plugin / "widget-release.php").read_text(encoding="utf-8")
if (
    not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
    or manifest["file"] != "widget.js"
    or manifest["integrity"] != digest
    or f"WIDGET_VERSION = '{version}'" not in contract
    or f"const VERSION = '{version}';" not in release
    or f"const ASSET_PATH = '/widget/assets/{version}/widget.js';" not in release
    or f"const INTEGRITY = '{digest}';" not in release
):
    raise SystemExit("Widget asset release does not match the built bundle or shared contract.")

output = integration / f"{slug}.zip"
files = ("blue-lines-ai-chat.php", "readme.txt", "uninstall.php", "widget-release.php")
with TemporaryDirectory(dir=integration) as temporary:
    archive_path = Path(temporary) / output.name
    with ZipFile(archive_path, "w", compression=ZIP_STORED) as archive:
        for name in files:
            info = ZipInfo(f"{slug}/{name}", date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, (plugin / name).read_bytes())
    archive_path.replace(output)
print(f"{output.relative_to(repo)}  sha256:{sha256(output.read_bytes()).hexdigest()}")
