import json
import re
from pathlib import Path


from backend.storage import library_root

ROOT = library_root()
INDEX_PATH = ROOT / "wiki" / "index.json"
CARDS_DIR = ROOT / "wiki" / "cards"
BAD_CHARS = re.compile(r'[/\\:*?"<>|]')


def slugify(title: str, default: str = "") -> str:
    slug = re.sub(r"-{2,}", "-", BAD_CHARS.sub("-", title)).strip(" -")
    return slug or default


def load_index() -> dict:
    with INDEX_PATH.open(encoding="utf-8") as f:
        return json.load(f)


def find_document(doc_id: str) -> dict | None:
    index = load_index()
    for document in index["documents"]:
        if document["doc_id"] == doc_id:
            return document
    return None


def find_cards(doc_id: str, root: Path | None = None) -> list[Path]:
    cards_dir = CARDS_DIR if root is None else root / "wiki" / "cards"
    return sorted(cards_dir.glob(f"{doc_id}-*.md"))


def iter_snapshots(external_dir: Path | None = None):
    directory = (ROOT / "source/external") if external_dir is None else external_dir
    if not directory.is_dir():
        return
    for path in sorted(directory.glob("*/snapshot.json")):
        try:
            meta = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(meta, dict) and isinstance(meta.get("doc_id"), str):
            yield path, meta


def find_card_path(doc_id: str) -> Path:
    paths = find_cards(doc_id)
    if not paths:
        raise SystemExit(f"未找到 doc_id={doc_id} 的 card")
    if len(paths) > 1:
        raise SystemExit(f"doc_id={doc_id} 的 card 不唯一")
    return paths[0]


def find_source(document: dict) -> tuple[Path, dict | None]:
    if document['doc_type'] != 'external_resource':
        return ROOT / document['source'], None
    matches = [
        (path.parent / 'source.md', snapshot)
        for path, snapshot in iter_snapshots()
        if snapshot['doc_id'] == document['doc_id']
    ]
    if len(matches) != 1:
        raise SystemExit(f"doc_id={document['doc_id']} 的快照数量为 {len(matches)}；请核对或读取 {document['source']}")
    path, snapshot = matches[0]
    if snapshot['status'] != 'success':
        raise SystemExit(f"快照状态为 {snapshot['status']}：{path.parent}")
    return path, snapshot
