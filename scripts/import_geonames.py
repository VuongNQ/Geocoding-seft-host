"""Create a local, read-only GeoNames observation index from the official VN.zip."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import unicodedata
from urllib.request import urlopen
from zipfile import ZipFile

SOURCE = "https://download.geonames.org/export/dump/VN.zip"
PREFIX = re.compile(r"^(?:thành phố|thị xã|thị trấn|khu phố|phường|huyện|quận|tỉnh|xã|thôn|ấp|làng|bản|xóm)\s+")
ASCII_PREFIX = re.compile(r"^(?:thanh pho|thi xa|thi tran|khu pho|phuong|huyen|quan|tinh|xa|thon|ap|lang|ban|xom)\s+")


def keys(name):
    value = " ".join(unicodedata.normalize("NFC", name).lower().split())
    exact = PREFIX.sub("", value)
    folded = "".join(c for c in unicodedata.normalize("NFD", exact.replace("đ", "d"))
                     if unicodedata.category(c) != "Mn")
    return exact, ASCII_PREFIX.sub("", folded)


def build(archive, destination):
    digest = hashlib.sha256(archive).hexdigest()
    with ZipFile(io.BytesIO(archive)) as source:
        info = source.getinfo("VN.txt")
        date = "%04d-%02d-%02d" % info.date_time[:3]
        with source.open(info) as stream:
            rows = [line.decode("utf-8").rstrip("\r\n").split("\t") for line in stream]
    records = [r for r in rows if r[8] == "VN" and r[6] in {"A", "P"}]
    if not records:
        raise ValueError("Empty VN administrative / populated place extract")

    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as temp:
        temp_path = Path(temp.name)
    try:
        db = sqlite3.connect(temp_path)
        try:
            db.executescript("""
                CREATE TABLE snapshot(date TEXT, sha256 TEXT);
                CREATE TABLE place(id INTEGER PRIMARY KEY, name TEXT, code TEXT, parents TEXT);
                CREATE TABLE alias(folded TEXT, exact TEXT, place_id INTEGER,
                                   PRIMARY KEY(folded, exact, place_id)) WITHOUT ROWID;
            """)
            db.execute("INSERT INTO snapshot VALUES (?,?)", (date, digest))
            # Resolve each ancestor only by an exact parent-code path. Keep gaps visible.
            admin = {}
            for r in records:
                if re.fullmatch(r"ADM[1-4]", r[7]):
                    level = int(r[7][-1])
                    path = tuple(r[10:10 + level])
                    if path[-1]:
                        admin.setdefault(path, []).append(r[1])
            for r in records:
                depth = int(r[7][3]) - 1 if re.fullmatch(r"ADM[1-4]H?", r[7]) else 4
                parents = []
                for level in range(1, depth + 1):
                    names = admin.get(tuple(r[10:10 + level]), [])
                    if len(names) == 1:
                        parents.append(names[0])
                db.execute("INSERT INTO place VALUES (?,?,?,?)",
                           (int(r[0]), r[1], r[7], json.dumps(parents, ensure_ascii=False)))
                aliases = {keys(n) for n in [r[1], r[2], *r[3].split(",")] if n.strip()}
                db.executemany("INSERT INTO alias VALUES (?,?,?)",
                               ((folded, exact, int(r[0])) for exact, folded in aliases if folded))
            db.commit()
        finally:
            db.close()
        # Readable by the unprivileged Node user in the demo container.
        temp_path.chmod(0o644)
        os.replace(temp_path, destination)
    finally:
        temp_path.unlink(missing_ok=True)
    print(f"{destination}: {len(records)} places, snapshot {date}, sha256 {digest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", type=Path, help="Use a previously downloaded VN.zip")
    parser.add_argument("--output", type=Path, default=Path("data/geonames.sqlite"))
    args = parser.parse_args()
    if args.zip:
        content = args.zip.read_bytes()
    else:
        with urlopen(SOURCE, timeout=90) as response:
            content = response.read()
    build(content, args.output)
